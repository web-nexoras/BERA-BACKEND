"use strict";

const mongoose = require("mongoose");
const Order = require("./order.model");
const Payment = require("../payment/payment.model");
const PaymentAttempt = require("../payment/paymentAttempt.model");
const User = require("../auth/auth.model");
const { releaseStock } = require("../inventory/inventory.service");
const { recordAuditLog } = require("../audit/auditLog.service");
const { sendOrderExpiredEmail, sendOrderExpiringEmail } = require("../../services/email.service");
const logger = require("../../utils/logger");

const EXPIRABLE_ORDER_STATUSES = ["awaiting_payment", "pending"];
const EXPIRABLE_PAYMENT_STATUSES = ["unpaid", "rejected", "failed", "pending"];

async function releaseOrderStockIdempotent(order, session, note = "Order stock released") {
  if (!order) return false;
  const locked = await Order.findOneAndUpdate(
    { _id: order._id, stockReleased: { $ne: true } },
    { $set: { stockReleased: true } },
    { session, returnDocument: "after" },
  );
  if (!locked) return false;
  for (const item of locked.items || []) {
    await releaseStock(String(item.variant), item.quantity, session, locked.orderNumber);
  }
  logger.info(note, { orderId: locked._id, orderNumber: locked.orderNumber });
  return true;
}

async function expireSingleOrderIfDue(orderOrId) {
  const orderId = typeof orderOrId === "object" ? orderOrId._id : orderOrId;
  const candidate = typeof orderOrId === "object"
    ? orderOrId
    : await Order.findById(orderId).lean();
  if (!candidate) return candidate;

  const now = new Date();
  const isDue =
    candidate.paymentMethod !== "cod"
    && candidate.paymentExpiresAt
    && new Date(candidate.paymentExpiresAt) <= now
    && EXPIRABLE_ORDER_STATUSES.includes(candidate.orderStatus)
    && EXPIRABLE_PAYMENT_STATUSES.includes(candidate.paymentStatus);

  if (!isDue) return candidate;

  const session = await mongoose.startSession();
  let expiredOrder = null;
  try {
    session.startTransaction();
    expiredOrder = await Order.findOneAndUpdate(
      {
        _id: candidate._id,
        orderStatus: { $in: EXPIRABLE_ORDER_STATUSES },
        paymentStatus: { $in: EXPIRABLE_PAYMENT_STATUSES },
        paymentExpiresAt: { $lte: now },
      },
      {
        $set: {
          orderStatus: "expired",
          cancelReason: "Payment window expired",
        },
        $push: {
          statusHistory: {
            status: "expired",
            note: "Order expired after payment window elapsed",
            updatedAt: now,
          },
        },
      },
      { session, returnDocument: "after", runValidators: true },
    );

    if (!expiredOrder) {
      await session.commitTransaction();
      return Order.findById(candidate._id).lean();
    }

    await releaseOrderStockIdempotent(expiredOrder, session, "Stock released on order expiry");
    await Payment.updateMany(
      { order: expiredOrder._id, status: { $in: ["pending", "failed"] } },
      { $set: { status: "cancelled" } },
      { session },
    );
    await PaymentAttempt.updateMany(
      { order: expiredOrder._id, status: { $in: ["initiated", "awaiting_verification", "rejected", "failed"] } },
      { $set: { status: "expired" } },
      { session },
    );
    await session.commitTransaction();
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    logger.error("Failed expiring order", { orderId: candidate._id, err: err.message });
    return candidate;
  } finally {
    await session.endSession();
  }

  if (expiredOrder) {
    const { delByPattern } = require("../../config/redis");
    await Promise.all([delByPattern("products:*"), delByPattern("product:*")]).catch(() => {});
    await recordAuditLog({
      actorRole: "system",
      action: "order.expired",
      targetType: "Order",
      targetId: String(expiredOrder._id),
      note: `Expired ${expiredOrder.orderNumber} and released reserved stock`,
    });

    const notifyExpired = async () => {
      try {
        const recipient = expiredOrder.user
          ? await User.findById(expiredOrder.user).select("name email").lean()
          : { name: expiredOrder.shippingAddress?.recipientName, email: expiredOrder.shippingAddress?.email || expiredOrder.guestEmail };
        if (recipient?.email) {
          await sendOrderExpiredEmail(recipient, expiredOrder);
        }
      } catch (emailErr) {
        logger.error("Failed sending expired order email", { orderId: expiredOrder._id, error: emailErr.message });
      }
    };
    if (process.env.NODE_ENV === "test") await notifyExpired();
    else void notifyExpired();
  }

  return expiredOrder ? (typeof expiredOrder.toObject === "function" ? expiredOrder.toObject() : expiredOrder) : candidate;
}

async function expireDueOrdersBatch() {
  const now = new Date();
  const dueOrders = await Order.find({
    paymentMethod: { $ne: "cod" },
    orderStatus: { $in: EXPIRABLE_ORDER_STATUSES },
    paymentStatus: { $in: EXPIRABLE_PAYMENT_STATUSES },
    paymentExpiresAt: { $ne: null, $lte: now },
  }).lean();

  let expiredCount = 0;
  for (const order of dueOrders) {
    const res = await expireSingleOrderIfDue(order);
    if (res?.orderStatus === "expired") expiredCount += 1;
  }

  // Also send "expiring soon" reminders once when <= 2 hours remain.
  const twoHoursLater = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const soonOrders = await Order.find({
    paymentMethod: { $ne: "cod" },
    orderStatus: "awaiting_payment",
    paymentStatus: { $in: ["unpaid", "rejected", "failed"] },
    expiringSoonNotifiedAt: null,
    paymentExpiresAt: { $gt: now, $lte: twoHoursLater },
  }).lean();

  let notifiedSoon = 0;
  for (const order of soonOrders) {
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, expiringSoonNotifiedAt: null },
      { $set: { expiringSoonNotifiedAt: now } },
    );
    if (!claimed) continue;
    try {
      const recipient = order.user
        ? await User.findById(order.user).select("name email").lean()
        : { name: order.shippingAddress?.recipientName, email: order.shippingAddress?.email || order.guestEmail };
      if (recipient?.email) {
        await sendOrderExpiringEmail(recipient, order);
        notifiedSoon += 1;
      }
    } catch (err) {
      logger.error("Failed sending expiring-soon email", { orderId: order._id, error: err.message });
    }
  }

  return { checked: dueOrders.length, expiredCount, notifiedSoon };
}

module.exports = {
  releaseOrderStockIdempotent,
  expireSingleOrderIfDue,
  expireDueOrdersBatch,
  EXPIRABLE_ORDER_STATUSES,
  EXPIRABLE_PAYMENT_STATUSES,
};
