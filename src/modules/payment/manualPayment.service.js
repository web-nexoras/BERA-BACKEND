"use strict";

const mongoose = require("mongoose");
const { StatusCodes } = require("http-status-codes");
const AppError = require("../../utils/AppError");
const logger = require("../../utils/logger");
const env = require("../../config/env");
const Order = require("../order/order.model");
const Payment = require("./payment.model");
const PaymentAttempt = require("./paymentAttempt.model");
const Settings = require("../admin/settings.model");
const User = require("../auth/auth.model");
const { sanitizePhoneNumber } = require("../../utils/helpers");
const {
  maskNumberValue,
  recordAuditLog,
} = require("../audit/auditLog.service");
const {
  formatPaymentNumberDisplay,
} = require("../admin/paymentSettings.service");
const { uploadHardenedImage } = require("../../utils/imageUpload");
const { expireSingleOrderIfDue } = require("../order/orderExpiry.service");
const {
  sendPaymentSubmittedEmail,
  sendPaymentVerifiedEmail,
  sendPaymentPartialEmail,
  sendPaymentRejectedEmail,
} = require("../../services/email.service");

const TRX_PATTERNS = {
  bkash: /^[A-Z0-9]{8,14}$/,
  nagad: /^[A-Z0-9]{8,20}$/,
  rocket: /^[A-Z0-9]{8,20}$/,
};

const PROVIDER_LABELS = {
  bkash: "bKash",
  nagad: "Nagad",
  rocket: "Rocket",
};

function validateAndNormalizeTrxId(provider, rawTrxId) {
  const trxId = String(rawTrxId || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  const pattern = TRX_PATTERNS[provider];
  if (!pattern) {
    throw new AppError(
      "Unsupported manual payment provider.",
      StatusCodes.BAD_REQUEST,
    );
  }
  if (!pattern.test(trxId)) {
    throw new AppError(
      `Invalid ${PROVIDER_LABELS[provider] || provider} Transaction ID format (8-20 alphanumeric characters).`,
      StatusCodes.BAD_REQUEST,
    );
  }
  return trxId;
}

function isDuplicateTrxIdError(err) {
  return (
    err?.code === 11000 &&
    Boolean(
      err.keyPattern?.trxId ||
      err.keyValue?.trxId ||
      String(err.message).includes("trxId"),
    )
  );
}

async function submitManualPayment({
  userId,
  orderId,
  provider,
  trxId: rawTrxId,
  senderNumber: rawSender,
  screenshotBuffer = null,
  reqMeta = {},
}) {
  if (!PROVIDER_LABELS[provider]) {
    throw new AppError(
      "Unsupported mobile banking provider.",
      StatusCodes.BAD_REQUEST,
    );
  }

  let order = await Order.findOne({ _id: orderId, user: userId });
  if (!order) {
    throw new AppError("Order not found.", StatusCodes.NOT_FOUND);
  }
  order = await expireSingleOrderIfDue(order);
  if (order.orderStatus === "expired" || order.orderStatus === "cancelled") {
    throw new AppError(
      `Cannot submit payment for a ${order.orderStatus} order.`,
      StatusCodes.CONFLICT,
    );
  }
  if (["paid", "overpaid", "cod_collected"].includes(order.paymentStatus)) {
    throw new AppError(
      "This order has already been paid.",
      StatusCodes.CONFLICT,
    );
  }

  const settings = await Settings.getSettings();
  const maxAttempts = Number(settings.maxManualPaymentAttempts ?? 5);
  if (
    order.manualSubmissionLocked ||
    Number(order.manualSubmissionAttempts || 0) >= maxAttempts
  ) {
    if (!order.manualSubmissionLocked) {
      await Order.updateOne(
        { _id: order._id },
        { $set: { manualSubmissionLocked: true } },
      );
    }
    throw new AppError(
      "Too many payment verification attempts on this order. Please contact customer support.",
      StatusCodes.LOCKED,
    );
  }

  const methodCfg = settings.manualPaymentMethods?.[provider];
  if (!methodCfg?.enabled || !methodCfg?.number) {
    throw new AppError(
      `${PROVIDER_LABELS[provider]} manual payment is currently unavailable.`,
      StatusCodes.CONFLICT,
    );
  }

  const trxId = validateAndNormalizeTrxId(provider, rawTrxId);
  const senderNumber = sanitizePhoneNumber(rawSender);
  if (!senderNumber) {
    throw new AppError(
      "Please provide a valid Bangladeshi sender mobile number (01[3-9]XXXXXXXX).",
      StatusCodes.BAD_REQUEST,
    );
  }

  // Check TrxID before upload.
  const duplicate = await PaymentAttempt.findOne({ provider, trxId }).lean();
  if (duplicate) {
    throw new AppError(
      `This ${PROVIDER_LABELS[provider]} Transaction ID (${trxId}) has already been submitted.`,
      StatusCodes.CONFLICT,
    );
  }

  let screenshotUrl = "";
  let screenshotPublicId = "";
  if (screenshotBuffer) {
    const uploaded = await uploadHardenedImage(
      screenshotBuffer,
      "bera-fashion/payment-proofs",
    );
    screenshotUrl = uploaded.url;
    screenshotPublicId = uploaded.publicId;
  }

  // Calculate amount server-side.
  const remainingBalance =
    Number(order.balanceDue || 0) > 0
      ? Number(order.balanceDue)
      : Number(order.pricing.total);

  let attempt;
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    try {
      [attempt] = await PaymentAttempt.create(
        [
          {
            order: order._id,
            user: userId || null,
            method: provider,
            provider,
            paymentChannel: "mobile_banking",
            receivingNumber: methodCfg.number,
            receivingNumberMasked: maskNumberValue(methodCfg.number),
            receivingAccountType: methodCfg.accountType || "Personal",
            trxId,
            senderNumber,
            senderNumberMasked: maskNumberValue(senderNumber),
            expectedAmount: remainingBalance,
            screenshotUrl,
            screenshotPublicId,
            status: "awaiting_verification",
            submittedAt: new Date(),
            submittedIp: reqMeta.ip || "",
          },
        ],
        { session },
      );
    } catch (err) {
      if (isDuplicateTrxIdError(err)) {
        throw new AppError(
          `This ${PROVIDER_LABELS[provider]} Transaction ID (${trxId}) has already been used.`,
          StatusCodes.CONFLICT,
        );
      }
      throw err;
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id },
      {
        $set: {
          paymentMethod: provider,
          paymentStatus: "awaiting_verification",
          orderStatus: "pending",
          isSeen: false,
        },
        $inc: { manualSubmissionAttempts: 1 },
        $push: {
          statusHistory: {
            status: "pending",
            note: `${PROVIDER_LABELS[provider]} TrxID submitted for verification (${trxId})`,
            updatedBy: userId || null,
            updatedAt: new Date(),
          },
        },
      },
      { session, returnDocument: "after", runValidators: true },
    );

    await Payment.findOneAndUpdate(
      { order: order._id },
      {
        $set: {
          order: order._id,
          user: userId || null,
          gateway: null,
          method: provider,
          paymentChannel: "mobile_banking",
          paymentMethodLabel: `${PROVIDER_LABELS[provider]} (${methodCfg.accountType || "Personal"})`,
          transactionId: trxId,
          amount: remainingBalance,
          status: "pending",
        },
      },
      { upsert: true, session },
    );

    await session.commitTransaction();
    order = updatedOrder;
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }

  await recordAuditLog({
    actor: userId,
    actorRole: "customer",
    action: "payment.manual_submitted",
    targetType: "PaymentAttempt",
    targetId: String(attempt._id),
    ip: reqMeta.ip || "",
    userAgent: reqMeta.userAgent || "",
    newValueMasked: {
      provider,
      senderMasked: attempt.senderNumberMasked,
      expectedAmount: remainingBalance,
    },
    metadata: { orderId: String(order._id), orderNumber: order.orderNumber },
  });

  const notify = async () => {
    try {
      const user = await User.findById(userId).select("name email").lean();
      if (user?.email) await sendPaymentSubmittedEmail(user, order, attempt);
    } catch (e) {
      logger.error("Failed sending payment submitted email", {
        error: e.message,
      });
    }
  };
  if (env.NODE_ENV === "test") await notify();
  else void notify();

  return { order, attempt };
}

async function correctManualTrxId({
  userId,
  orderId,
  trxId: rawTrxId,
  reqMeta = {},
}) {
  const order = await Order.findOne({ _id: orderId, user: userId });
  if (!order) throw new AppError("Order not found.", StatusCodes.NOT_FOUND);
  if (order.paymentStatus !== "awaiting_verification") {
    throw new AppError(
      "Transaction ID can only be corrected while payment awaits verification.",
      StatusCodes.CONFLICT,
    );
  }

  const latestAttempt = await PaymentAttempt.findOne({
    order: order._id,
    status: "awaiting_verification",
  }).sort({ createdAt: -1 });
  if (!latestAttempt) {
    throw new AppError(
      "No pending payment submission found to correct.",
      StatusCodes.NOT_FOUND,
    );
  }
  if ((latestAttempt.correctionCount || 0) >= 1) {
    throw new AppError(
      "You can only correct the Transaction ID once while unverified.",
      StatusCodes.CONFLICT,
    );
  }

  const newTrxId = validateAndNormalizeTrxId(latestAttempt.provider, rawTrxId);
  if (newTrxId === latestAttempt.trxId) {
    throw new AppError(
      "New Transaction ID must be different from the current one.",
      StatusCodes.BAD_REQUEST,
    );
  }

  const oldTrxId = latestAttempt.trxId;
  try {
    latestAttempt.trxId = newTrxId;
    latestAttempt.isCorrection = true;
    latestAttempt.correctionCount = (latestAttempt.correctionCount || 0) + 1;
    await latestAttempt.save();
  } catch (err) {
    if (isDuplicateTrxIdError(err)) {
      throw new AppError(
        `This ${PROVIDER_LABELS[latestAttempt.provider]} Transaction ID has already been submitted elsewhere.`,
        StatusCodes.CONFLICT,
      );
    }
    throw err;
  }

  await Payment.updateOne(
    { order: order._id },
    { $set: { transactionId: newTrxId } },
  );
  await recordAuditLog({
    actor: userId,
    actorRole: "customer",
    action: "payment.trxid_corrected",
    targetType: "PaymentAttempt",
    targetId: String(latestAttempt._id),
    ip: reqMeta.ip || "",
    oldValueMasked: { trxId: oldTrxId },
    newValueMasked: { trxId: newTrxId },
    metadata: { orderId: String(order._id), orderNumber: order.orderNumber },
  });

  return { order, attempt: latestAttempt };
}

async function verifyManualPaymentByAdmin({
  adminId,
  orderId,
  action,
  receivedAmount,
  rejectionReason,
  adminNote,
  reqMeta = {},
}) {
  const order = await Order.findById(orderId);
  if (!order) throw new AppError("Order not found.", StatusCodes.NOT_FOUND);

  const attempt = await PaymentAttempt.findOne({
    order: order._id,
    status: { $in: ["awaiting_verification", "partial"] },
  }).sort({ createdAt: -1 });
  if (!attempt) {
    throw new AppError(
      "No submitted payment awaiting verification was found for this order.",
      StatusCodes.CONFLICT,
    );
  }

  const adminUser = await User.findById(adminId)
    .select("name email role")
    .lean();
  const now = new Date();

  if (action === "reject") {
    const reason = String(rejectionReason || "").trim();
    if (reason.length < 4) {
      throw new AppError(
        "A rejection reason of at least 4 characters is required.",
        StatusCodes.BAD_REQUEST,
      );
    }

    const session = await mongoose.startSession();
    let updatedOrder;
    try {
      session.startTransaction();
      attempt.status = "rejected";
      attempt.rejectionReason = reason;
      attempt.adminNote = String(adminNote || "").trim();
      attempt.verifiedBy = adminId;
      attempt.verifiedAt = now;
      await attempt.save({ session });

      updatedOrder = await Order.findOneAndUpdate(
        { _id: order._id },
        {
          $set: {
            paymentStatus: "rejected",
            orderStatus: "awaiting_payment",
            verifiedBy: adminId,
            verifiedAt: now,
            isSeen: true,
            ...(!order.isSeen ? { seenAt: now, seenBy: adminId } : {}),
            ...(attempt.adminNote ? { adminNotes: attempt.adminNote } : {}),
          },
          $push: {
            statusHistory: {
              status: "awaiting_payment",
              note: `Payment rejected (${attempt.trxId}): ${reason}`,
              updatedBy: adminId,
              updatedAt: now,
            },
          },
        },
        { session, returnDocument: "after" },
      );

      await Payment.updateOne(
        { order: order._id },
        { $set: { status: "failed" } },
        { session },
      );
      await session.commitTransaction();
    } catch (err) {
      if (session.inTransaction()) await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }

    await recordAuditLog({
      actor: adminUser || adminId,
      actorRole: adminUser?.role || "admin",
      actorEmail: adminUser?.email || "",
      action: "payment.admin_rejected",
      targetType: "Order",
      targetId: String(order._id),
      ip: reqMeta.ip || "",
      userAgent: reqMeta.userAgent || "",
      oldValueMasked: {
        paymentStatus: order.paymentStatus,
        trxId: attempt.trxId,
      },
      newValueMasked: { paymentStatus: "rejected", reason },
      note: reason,
    });

    const notifyReject = async () => {
      try {
        const customer = order.user
          ? await User.findById(order.user).select("name email").lean()
          : {
              name: order.shippingAddress?.recipientName,
              email: order.shippingAddress?.email || order.guestEmail,
            };
        if (customer?.email) {
          const retryUrl = `${(env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "")}/account/orders/${order._id}?pay=1`;
          await sendPaymentRejectedEmail(
            customer,
            updatedOrder,
            attempt,
            retryUrl,
          );
        }
      } catch (e) {
        logger.error("Failed sending payment rejected email", {
          error: e.message,
        });
      }
    };
    if (env.NODE_ENV === "test") await notifyReject();
    else void notifyReject();

    return { order: updatedOrder, attempt };
  }

  // Check amount against balance.
  const receivedNum = Number(receivedAmount);
  if (!Number.isFinite(receivedNum) || receivedNum <= 0) {
    throw new AppError(
      "Enter the actual amount received (> 0 BDT).",
      StatusCodes.BAD_REQUEST,
    );
  }

  const orderTotal = Number(order.pricing.total);
  const previousReceived = Number(order.receivedAmount || 0);
  const cumulativeReceived = Number(
    (previousReceived + receivedNum).toFixed(2),
  );
  const diff = Number((cumulativeReceived - orderTotal).toFixed(2));

  let nextPaymentStatus;
  let nextAttemptStatus;
  let nextOrderStatus = order.orderStatus;
  let balanceDue = 0;
  let overpaidBy = 0;

  if (diff < 0) {
    nextPaymentStatus = "partial";
    nextAttemptStatus = "partial";
    nextOrderStatus = "awaiting_payment";
    balanceDue = Math.abs(diff);
  } else if (diff === 0) {
    nextPaymentStatus = "paid";
    nextAttemptStatus = "paid";
    nextOrderStatus =
      order.orderStatus === "awaiting_payment" ||
      order.orderStatus === "pending"
        ? "confirmed"
        : order.orderStatus;
  } else {
    const noteTrimmed = String(adminNote || "").trim();
    if (noteTrimmed.length < 4) {
      throw new AppError(
        `Overpaid by BDT ${diff}. Add an admin note explaining refund or adjustment before confirming.`,
        StatusCodes.BAD_REQUEST,
      );
    }
    nextPaymentStatus = "overpaid";
    nextAttemptStatus = "overpaid";
    nextOrderStatus =
      order.orderStatus === "awaiting_payment" ||
      order.orderStatus === "pending"
        ? "confirmed"
        : order.orderStatus;
    overpaidBy = diff;
  }

  const session = await mongoose.startSession();
  let updatedOrder;
  try {
    session.startTransaction();
    attempt.status = nextAttemptStatus;
    attempt.receivedAmount = receivedNum;
    attempt.balanceDue = balanceDue;
    attempt.overpaidBy = overpaidBy;
    attempt.adminNote = String(adminNote || "").trim();
    attempt.verifiedBy = adminId;
    attempt.verifiedAt = now;
    await attempt.save({ session });

    updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id },
      {
        $set: {
          paymentStatus: nextPaymentStatus,
          orderStatus: nextOrderStatus,
          receivedAmount: cumulativeReceived,
          balanceDue,
          overpaidBy,
          verifiedBy: adminId,
          verifiedAt: now,
          manualSubmissionLocked: false,
          isSeen: true,
          ...(!order.isSeen ? { seenAt: now, seenBy: adminId } : {}),
          ...(attempt.adminNote ? { adminNotes: attempt.adminNote } : {}),
        },
        $push: {
          statusHistory: {
            status: nextOrderStatus,
            note:
              nextPaymentStatus === "partial"
                ? `Partial payment verified: received ৳${receivedNum}, balance due ৳${balanceDue}`
                : nextPaymentStatus === "overpaid"
                  ? `Overpaid payment verified: received ৳${receivedNum} (+৳${overpaidBy}). ${attempt.adminNote}`
                  : `Payment verified (৳${receivedNum}, TrxID ${attempt.trxId})`,
            updatedBy: adminId,
            updatedAt: now,
          },
        },
      },
      { session, returnDocument: "after", runValidators: true },
    );

    await Payment.updateOne(
      { order: order._id },
      {
        $set: {
          status: nextPaymentStatus === "partial" ? "pending" : "completed",
          amount: cumulativeReceived,
          ...(nextPaymentStatus !== "partial" ? { paidAt: now } : {}),
        },
      },
      { session },
    );

    await session.commitTransaction();
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }

  await recordAuditLog({
    actor: adminUser || adminId,
    actorRole: adminUser?.role || "admin",
    actorEmail: adminUser?.email || "",
    action: `payment.admin_${nextPaymentStatus}`,
    targetType: "Order",
    targetId: String(order._id),
    ip: reqMeta.ip || "",
    userAgent: reqMeta.userAgent || "",
    oldValueMasked: {
      paymentStatus: order.paymentStatus,
      receivedAmount: previousReceived,
    },
    newValueMasked: {
      paymentStatus: nextPaymentStatus,
      receivedAmount: cumulativeReceived,
      balanceDue,
      overpaidBy,
      trxId: attempt.trxId,
    },
    note: attempt.adminNote || "",
  });

  const notifyVerified = async () => {
    try {
      const customer = order.user
        ? await User.findById(order.user).select("name email").lean()
        : {
            name: order.shippingAddress?.recipientName,
            email: order.shippingAddress?.email || order.guestEmail,
          };
      if (customer?.email) {
        if (nextPaymentStatus === "partial") {
          await sendPaymentPartialEmail(customer, updatedOrder, attempt);
        } else {
          await sendPaymentVerifiedEmail(customer, updatedOrder, attempt);
        }
      }
    } catch (e) {
      logger.error("Failed sending payment verification email", {
        error: e.message,
      });
    }
  };
  if (env.NODE_ENV === "test") await notifyVerified();
  else void notifyVerified();

  return { order: updatedOrder, attempt };
}

module.exports = {
  PROVIDER_LABELS,
  validateAndNormalizeTrxId,
  submitManualPayment,
  correctManualTrxId,
  verifyManualPaymentByAdmin,
  formatPaymentNumberDisplay,
};
