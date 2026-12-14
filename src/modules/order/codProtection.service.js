"use strict";

const crypto = require("crypto");
const axios = require("axios");
const { StatusCodes } = require("http-status-codes");
const env = require("../../config/env");
const AppError = require("../../utils/AppError");
const logger = require("../../utils/logger");
const Order = require("./order.model");
const OtpVerification = require("../auth/otpVerification.model");
const { sanitizePhoneNumber } = require("../../utils/helpers");
const { getDhakaDayBounds } = require("../../utils/dhakaTime");

async function dispatchSmsOtp(phone, code) {
  if (env.COD_OTP_PROVIDER_URL) {
    await axios.post(
      env.COD_OTP_PROVIDER_URL,
      { phone, code, message: `BERA FASHION COD verification code: ${code}` },
      {
        headers: {
          "Content-Type": "application/json",
          ...(env.COD_OTP_PROVIDER_KEY ? { Authorization: `Bearer ${env.COD_OTP_PROVIDER_KEY}` } : {}),
        },
        timeout: 8000,
      },
    );
    return { channel: "sms_provider" };
  }
  logger.warn("COD_OTP_PROVIDER_URL not configured; OTP generated internally", {
    phoneSuffix: String(phone).slice(-4),
  });
  return { channel: "internal" };
}

async function sendCodPhoneOtp(userId, rawPhone) {
  const phone = sanitizePhoneNumber(rawPhone);
  if (!phone) {
    throw new AppError("Please provide a valid Bangladeshi mobile number.", StatusCodes.BAD_REQUEST);
  }
  const code = crypto.randomInt(100000, 1000000).toString();
  const codeHash = crypto.createHash("sha256").update(code).digest("hex");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  await OtpVerification.create({
    purpose: "cod_first_order",
    phone,
    user: userId || null,
    codeHash,
    expiresAt,
  });

  await dispatchSmsOtp(phone, code);
  return {
    phone,
    expiresInSeconds: 600,
    ...(env.NODE_ENV === "test" ? { devOtp: code } : {}),
  };
}

async function verifyCodPhoneOtp(userId, rawPhone, rawCode) {
  const phone = sanitizePhoneNumber(rawPhone);
  const code = String(rawCode || "").trim();
  if (!phone || !/^\d{6}$/.test(code)) {
    throw new AppError("Valid phone number and 6-digit OTP code are required.", StatusCodes.BAD_REQUEST);
  }
  const now = new Date();
  const doc = await OtpVerification.findOne({
    purpose: "cod_first_order",
    phone,
    expiresAt: { $gt: now },
  })
    .select("+codeHash")
    .sort({ createdAt: -1 });

  if (!doc) {
    throw new AppError("OTP has expired or was not requested.", StatusCodes.BAD_REQUEST);
  }
  if (doc.attempts >= doc.maxAttempts) {
    throw new AppError("Maximum OTP verification attempts reached. Request a new OTP.", StatusCodes.TOO_MANY_REQUESTS);
  }

  const candidateHash = crypto.createHash("sha256").update(code).digest("hex");
  if (candidateHash !== doc.codeHash) {
    await OtpVerification.updateOne({ _id: doc._id }, { $inc: { attempts: 1 } });
    throw new AppError("Incorrect verification code.", StatusCodes.BAD_REQUEST);
  }

  doc.verifiedAt = now;
  await doc.save();
  return { verified: true, phone };
}

async function checkCodAbuseAndLimits({ userId, phone, clientIp, settings }) {
  const { start, end } = getDhakaDayBounds();

  const maxPerPhone = Number(settings.codMaxPerPhonePerDay ?? 3);
  const phoneCountToday = await Order.countDocuments({
    "shippingAddress.phone": phone,
    paymentMethod: "cod",
    createdAt: { $gte: start, $lt: end },
    orderStatus: { $nin: ["cancelled", "expired"] },
  });
  if (phoneCountToday >= maxPerPhone) {
    throw new AppError(
      `Daily COD limit (${maxPerPhone} orders/day) reached for this phone number. Please pay via mobile banking instead.`,
      StatusCodes.TOO_MANY_REQUESTS,
    );
  }

  if (clientIp) {
    const maxPerIp = Number(settings.codMaxPerIpPerDay ?? 5);
    const ipCountToday = await Order.countDocuments({
      clientIp,
      paymentMethod: "cod",
      createdAt: { $gte: start, $lt: end },
      orderStatus: { $nin: ["cancelled", "expired"] },
    });
    if (ipCountToday >= maxPerIp) {
      throw new AppError(
        "Daily COD order limit reached from this network. Please use mobile banking instead.",
        StatusCodes.TOO_MANY_REQUESTS,
      );
    }
  }

  if (settings.codRequireFirstOrderOtp) {
    const hasCollectedCod = await Order.exists({
      "shippingAddress.phone": phone,
      paymentMethod: "cod",
      paymentStatus: "cod_collected",
    });
    if (!hasCollectedCod) {
      const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000);
      const otpVerified = await OtpVerification.findOne({
        purpose: "cod_first_order",
        phone,
        verifiedAt: { $gte: thirtyMinsAgo },
        ...(userId ? { $or: [{ user: userId }, { user: null }] } : {}),
      }).lean();
      if (!otpVerified) {
        const err = new AppError(
          "First-time Cash on Delivery requires phone OTP verification.",
          StatusCodes.FORBIDDEN,
        );
        err.code = "COD_OTP_REQUIRED";
        throw err;
      }
    }
  }

  const cancelledCount = await Order.countDocuments({
    $or: [
      ...(userId ? [{ user: userId }] : []),
      { "shippingAddress.phone": phone },
    ],
    orderStatus: { $in: ["cancelled", "expired"] },
  });
  const threshold = Number(settings.codAbuseCancellationThreshold ?? 2);
  return {
    cancelledCount,
    isHighRiskCustomer: cancelledCount >= threshold,
  };
}

module.exports = {
  sendCodPhoneOtp,
  verifyCodPhoneOtp,
  checkCodAbuseAndLimits,
};
