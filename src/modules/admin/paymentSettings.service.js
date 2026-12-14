"use strict";

const crypto = require("crypto");
const { StatusCodes } = require("http-status-codes");
const env = require("../../config/env");
const AppError = require("../../utils/AppError");
const logger = require("../../utils/logger");
const User = require("../auth/auth.model");
const Settings = require("./settings.model");
const settingsService = require("./settings.service");
const PendingPaymentChange = require("./pendingPaymentChange.model");
const AuditLog = require("../audit/auditLog.model");
const { recordAuditLog, maskNumberValue } = require("../audit/auditLog.service");
const { uploadHardenedImage, deleteImage } = require("../../utils/imageUpload");
const {
  escapeHtml,
  sendPaymentSettingConfirmEmail,
  sendPaymentSettingAlertEmail,
} = require("../../services/email.service");

const MANUAL_METHOD_KEYS = ["bkash", "nagad", "rocket"];
const ACCOUNT_TYPES = ["Personal", "PRA", "Merchant"];
const METHOD_LABELS = {
  bkash: "bKash",
  nagad: "Nagad",
  rocket: "Rocket",
};
const MAX_PASSWORD_FAILURES = 5;
const LOCK_MINUTES = 15;
const PENDING_TTL_MINUTES = 30;

function sanitizeInstructionsText(value) {
  return escapeHtml(String(value ?? "").replace(/<[^>]*>/g, "").trim()).slice(0, 600);
}

function normalizeManualMethodNumber(method, raw) {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("880") && digits.length >= 13) {
    digits = digits.slice(2);
  }
  if (method === "bkash" || method === "nagad") {
    if (!/^01[3-9]\d{8}$/.test(digits)) {
      throw new AppError(
        `${METHOD_LABELS[method] || method} number must be a valid 11-digit BD mobile number (01[3-9]XXXXXXXX).`,
        StatusCodes.BAD_REQUEST,
      );
    }
    return digits;
  }
  if (method === "rocket") {
    if (!/^01[3-9]\d{8,9}$/.test(digits)) {
      throw new AppError(
        "Rocket number must be an 11-digit BD mobile number or 12-digit Rocket account number.",
        StatusCodes.BAD_REQUEST,
      );
    }
    return digits;
  }
  throw new AppError("Unsupported manual payment method.", StatusCodes.BAD_REQUEST);
}

function formatPaymentNumberDisplay(digits) {
  const clean = String(digits || "").replace(/\D/g, "");
  if (!clean) return "";
  if (clean.length === 11) return `${clean.slice(0, 5)}-${clean.slice(5)}`;
  if (clean.length === 12) return `${clean.slice(0, 5)}-${clean.slice(5, 11)}-${clean.slice(11)}`;
  return clean;
}

function serializeMethodSnapshot(entry, maskNumbers) {
  const num = String(entry?.number || "");
  return {
    number: maskNumbers ? maskNumberValue(num) : num,
    maskedNumber: maskNumberValue(num),
    formattedNumber: maskNumbers ? maskNumberValue(num) : formatPaymentNumberDisplay(num),
    hasNumber: Boolean(num),
    accountType: entry?.accountType || "Personal",
    instructionsEn: entry?.instructionsEn || "",
    instructionsBn: entry?.instructionsBn || "",
    qrImageUrl: entry?.qrImageUrl || "",
    enabled: Boolean(entry?.enabled && num),
  };
}

async function formatSettingsForViewer(settings, viewer = null) {
  const obj = typeof settings.toObject === "function" ? settings.toObject() : { ...settings };
  const role = String(viewer?.role || "").toLowerCase();
  const canManagePayments = role === "admin" && viewer?.adminPermissions?.canManagePaymentSettings === true;

  const manual = {};
  for (const key of MANUAL_METHOD_KEYS) {
    manual[key] = serializeMethodSnapshot(obj.manualPaymentMethods?.[key], !canManagePayments);
  }

  let pendingPaymentChanges = [];
  let recentPaymentAuditLogs = [];
  if (canManagePayments) {
    const now = new Date();
    const pendingDocs = await PendingPaymentChange.find({
      status: "pending",
      expiresAt: { $gt: now },
    })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();
    pendingPaymentChanges = pendingDocs.map((doc) => ({
      _id: doc._id,
      method: doc.method,
      requestedByEmail: doc.requestedByEmail,
      requestedByName: doc.requestedByName,
      requestedIp: doc.requestedIp,
      oldValueMasked: doc.oldValueMasked,
      newValueMasked: doc.newValueMasked,
      expiresAt: doc.expiresAt,
      createdAt: doc.createdAt,
    }));

    recentPaymentAuditLogs = await AuditLog.find({
      targetType: { $in: ["PaymentSettings", "PendingPaymentChange"] },
    })
      .sort({ createdAt: -1 })
      .limit(15)
      .lean();
  }

  const ownerDoc = viewer?.id || viewer?._id
    ? await User.findById(viewer.id || viewer._id).select("totpEnabled paymentSettingsLocked role adminPermissions").lean()
    : null;

  return {
    ...obj,
    sslcommerzEnabled: Boolean(env.PAYMENT_SSLCOMMERZ_ENABLED && obj.sslcommerzEnabled),
    sslcommerzFlagEnabled: Boolean(env.PAYMENT_SSLCOMMERZ_ENABLED),
    manualPaymentMethods: manual,
    paymentSettingsMeta: {
      locked: Boolean(obj.paymentSettingsLocked || ownerDoc?.paymentSettingsLocked),
      lastChangedBy: obj.paymentSettingsLastChangedBy || null,
      lastChangedByName: obj.paymentSettingsLastChangedByName || "",
      lastChangedByEmail: obj.paymentSettingsLastChangedByEmail || "",
      lastChangedAt: obj.paymentSettingsLastChangedAt || null,
      viewerCanEdit: canManagePayments,
      ownerTotpEnabled: canManagePayments ? Boolean(ownerDoc?.totpEnabled) : true,
    },
    ...(canManagePayments ? { pendingPaymentChanges, recentPaymentAuditLogs } : {}),
  };
}

async function verifyOwnerPasswordWithLockout(ownerId, currentPassword) {
  const user = await User.findById(ownerId).select("+password +failedPasswordAttempts +passwordActionLockedUntil");
  if (!user) throw new AppError("Admin account not found.", StatusCodes.NOT_FOUND);
  if (user.role !== "admin" || user.adminPermissions?.canManagePaymentSettings !== true) {
    throw new AppError("Only an authorized Admin can modify payment settings.", StatusCodes.FORBIDDEN);
  }
  if (user.paymentSettingsLocked) {
    throw new AppError("Payment settings for this account are locked due to a security alert.", StatusCodes.FORBIDDEN);
  }

  const now = new Date();
  if (user.passwordActionLockedUntil && user.passwordActionLockedUntil > now) {
    throw new AppError(
      "Too many wrong password attempts. Payment settings actions are temporarily locked.",
      StatusCodes.TOO_MANY_REQUESTS,
    );
  }

  if (!user.password) {
    throw new AppError("Password re-entry is required. Please set an account password first.", StatusCodes.BAD_REQUEST);
  }

  const matches = await user.comparePassword(String(currentPassword || ""));
  if (!matches) {
    const failures = (user.failedPasswordAttempts || 0) + 1;
    const update = { failedPasswordAttempts: failures };
    if (failures >= MAX_PASSWORD_FAILURES) {
      update.passwordActionLockedUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
    }
    await User.updateOne({ _id: user._id }, { $set: update });
    const status = failures >= MAX_PASSWORD_FAILURES ? StatusCodes.TOO_MANY_REQUESTS : StatusCodes.UNAUTHORIZED;
    const msg =
      failures >= MAX_PASSWORD_FAILURES
        ? `Too many incorrect password attempts. Locked for ${LOCK_MINUTES} minutes.`
        : "Incorrect Admin password.";
    throw new AppError(msg, status);
  }

  if (user.failedPasswordAttempts > 0 || user.passwordActionLockedUntil) {
    await User.updateOne(
      { _id: user._id },
      { $set: { failedPasswordAttempts: 0, passwordActionLockedUntil: null } },
    );
  }

  return user;
}

async function requestPaymentMethodChange({ ownerId, method, payload = {}, qrFileBuffer = null, reqMeta = {} }) {
  if (!MANUAL_METHOD_KEYS.includes(method)) {
    throw new AppError("Method must be one of: bkash, nagad, rocket.", StatusCodes.BAD_REQUEST);
  }

  const settings = await Settings.getSettings();
  if (settings.paymentSettingsLocked) {
    throw new AppError("Payment settings are locked due to a security alert.", StatusCodes.FORBIDDEN);
  }

  const owner = await verifyOwnerPasswordWithLockout(ownerId, payload.currentPassword);
  const currentConfig = settings.manualPaymentMethods?.[method] || {};

  let nextNumber = currentConfig.number || "";
  if (payload.number !== undefined) {
    const trimmed = String(payload.number).trim();
    nextNumber = trimmed === "" ? "" : normalizeManualMethodNumber(method, trimmed);
  }

  const nextAccountType = payload.accountType !== undefined
    ? (ACCOUNT_TYPES.includes(payload.accountType) ? payload.accountType : "Personal")
    : (currentConfig.accountType || "Personal");

  const nextInstructionsEn = payload.instructionsEn !== undefined
    ? sanitizeInstructionsText(payload.instructionsEn)
    : (currentConfig.instructionsEn || "");
  const nextInstructionsBn = payload.instructionsBn !== undefined
    ? sanitizeInstructionsText(payload.instructionsBn)
    : (currentConfig.instructionsBn || "");

  let nextQrUrl = currentConfig.qrImageUrl || "";
  let nextQrPublicId = currentConfig.qrImagePublicId || "";
  if (payload.removeQr === true || payload.removeQr === "true") {
    nextQrUrl = "";
    nextQrPublicId = "";
  }
  if (qrFileBuffer) {
    const uploaded = await uploadHardenedImage(qrFileBuffer, "bera-fashion/payment-qr");
    nextQrUrl = uploaded.url;
    nextQrPublicId = uploaded.publicId;
  }

  const requestedEnabled = payload.enabled !== undefined
    ? (payload.enabled === true || payload.enabled === "true")
    : Boolean(currentConfig.enabled);

  if (requestedEnabled && !nextNumber) {
    throw new AppError(
      `A valid ${METHOD_LABELS[method]} receiving number is required before enabling this method.`,
      StatusCodes.BAD_REQUEST,
    );
  }

  const proposedConfig = {
    number: nextNumber,
    accountType: nextAccountType,
    instructionsEn: nextInstructionsEn,
    instructionsBn: nextInstructionsBn,
    qrImageUrl: nextQrUrl,
    qrImagePublicId: nextQrPublicId,
    enabled: Boolean(requestedEnabled && nextNumber),
  };

  const oldValueMasked = {
    number: maskNumberValue(currentConfig.number),
    accountType: currentConfig.accountType || "Personal",
    hasQr: Boolean(currentConfig.qrImageUrl),
    enabled: Boolean(currentConfig.enabled),
  };
  const newValueMasked = {
    number: maskNumberValue(proposedConfig.number),
    accountType: proposedConfig.accountType,
    hasQr: Boolean(proposedConfig.qrImageUrl),
    enabled: proposedConfig.enabled,
  };

  // Supersede any existing unconfirmed change for this method so only latest token stays active.
  await PendingPaymentChange.updateMany(
    { method, status: "pending" },
    { $set: { status: "superseded" } },
  );

  const rawConfirmToken = crypto.randomBytes(32).toString("hex");
  const rawRevokeToken = crypto.randomBytes(32).toString("hex");
  const confirmTokenHash = crypto.createHash("sha256").update(rawConfirmToken).digest("hex");
  const revokeTokenHash = crypto.createHash("sha256").update(rawRevokeToken).digest("hex");
  const expiresAt = new Date(Date.now() + PENDING_TTL_MINUTES * 60 * 1000);

  const pendingDoc = await PendingPaymentChange.create({
    requestedBy: owner._id,
    requestedByEmail: owner.email,
    requestedByName: owner.name || "Owner",
    requestedIp: reqMeta.ip || "",
    method,
    proposedConfig,
    oldValueMasked,
    newValueMasked,
    confirmTokenHash,
    revokeTokenHash,
    status: "pending",
    expiresAt,
  });

  await recordAuditLog({
    actor: owner,
    actorRole: owner.role,
    actorEmail: owner.email,
    action: "payment_setting.change_requested",
    targetType: "PendingPaymentChange",
    targetId: pendingDoc._id,
    ip: reqMeta.ip,
    userAgent: reqMeta.userAgent,
    oldValueMasked,
    newValueMasked,
    metadata: { method, expiresAt },
  });

  const frontendBase = (reqMeta.frontendOrigin || env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
  const confirmUrl = `${frontendBase}/admin/settings?confirmPaymentChange=${encodeURIComponent(rawConfirmToken)}`;
  const revokeUrl = `${frontendBase}/admin/settings?revokePaymentChange=${encodeURIComponent(rawRevokeToken)}`;

  const sendNotifications = async () => {
    try {
      await sendPaymentSettingConfirmEmail(owner, {
        method,
        actorName: owner.name,
        actorEmail: owner.email,
        oldValueMasked,
        newValueMasked,
        confirmUrl,
        revokeUrl,
        ip: reqMeta.ip,
        requestedAt: pendingDoc.createdAt,
      });

      const allOwners = await User.find({ role: "admin", "adminPermissions.canManagePaymentSettings": true, isBlocked: false }).select("name email").lean();
      for (const otherOwner of allOwners) {
        await sendPaymentSettingAlertEmail(otherOwner, {
          actorName: owner.name,
          actorEmail: owner.email,
          method,
          oldValueMasked,
          newValueMasked,
          revokeUrl,
          ip: reqMeta.ip,
          requestedAt: pendingDoc.createdAt,
        });
      }
    } catch (emailErr) {
      logger.error("Failed to send payment-setting confirmation/alert emails", { error: emailErr.message });
    }
  };

  if (env.NODE_ENV === "test") {
    await sendNotifications();
  } else {
    void sendNotifications();
  }

  return {
    pendingChange: {
      _id: pendingDoc._id,
      method,
      status: pendingDoc.status,
      expiresAt,
      oldValueMasked,
      newValueMasked,
    },
    ...(env.NODE_ENV === "test" ? { confirmToken: rawConfirmToken, revokeToken: rawRevokeToken } : {}),
  };
}

async function confirmPaymentMethodChange(rawToken, actorUser = null, reqMeta = {}) {
  const token = String(rawToken || "").trim();
  if (!token) throw new AppError("Confirmation token is required.", StatusCodes.BAD_REQUEST);

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const now = new Date();
  const pending = await PendingPaymentChange.findOne({ confirmTokenHash: tokenHash }).select("+confirmTokenHash");
  if (!pending) {
    throw new AppError("Invalid or already used confirmation link.", StatusCodes.BAD_REQUEST);
  }
  if (pending.status !== "pending") {
    throw new AppError("This confirmation link has already been used or revoked.", StatusCodes.GONE);
  }
  if (pending.expiresAt <= now) {
    await PendingPaymentChange.updateOne({ _id: pending._id, status: "pending" }, { $set: { status: "expired" } });
    throw new AppError("This confirmation link has expired (30 minute limit).", StatusCodes.GONE);
  }

  const settings = await Settings.getSettings();
  if (settings.paymentSettingsLocked) {
    throw new AppError("Payment settings are locked due to a security alert.", StatusCodes.FORBIDDEN);
  }
  const actor = actorUser?._id || actorUser?.id
    ? await User.findById(actorUser._id || actorUser.id).lean()
    : await User.findById(pending.requestedBy).lean();
  if (actor?.paymentSettingsLocked) {
    throw new AppError("Owner payment settings are locked due to a security alert.", StatusCodes.FORBIDDEN);
  }

  // Atomically consume single-use token so concurrent clicks cannot apply twice.
  const consumed = await PendingPaymentChange.findOneAndUpdate(
    { _id: pending._id, status: "pending", expiresAt: { $gt: now } },
    { $set: { status: "confirmed", confirmedAt: now } },
    { returnDocument: "after" },
  );
  if (!consumed) {
    throw new AppError("Confirmation link is no longer valid.", StatusCodes.GONE);
  }

  const prevQrPublicId = settings.manualPaymentMethods?.[pending.method]?.qrImagePublicId || "";
  settings.set(`manualPaymentMethods.${pending.method}`, pending.proposedConfig);
  settings.paymentSettingsLastChangedBy = actor?._id || pending.requestedBy;
  settings.paymentSettingsLastChangedByName = actor?.name || pending.requestedByName || "Owner";
  settings.paymentSettingsLastChangedByEmail = actor?.email || pending.requestedByEmail || "";
  settings.paymentSettingsLastChangedAt = now;
  await settings.save();
  settingsService.invalidateSettingsCache();

  if (
    prevQrPublicId
    && prevQrPublicId !== pending.proposedConfig?.qrImagePublicId
    && !prevQrPublicId.startsWith("http")
  ) {
    try {
      await deleteImage(prevQrPublicId);
    } catch (cleanupErr) {
      logger.warn("Failed to remove old QR image after confirmation", { error: cleanupErr.message });
    }
  }

  await recordAuditLog({
    actor: actor || pending.requestedBy,
    actorRole: actor?.role || "admin",
    actorEmail: actor?.email || pending.requestedByEmail,
    action: "payment_setting.confirmed",
    targetType: "PaymentSettings",
    targetId: String(settings._id),
    ip: reqMeta.ip || pending.requestedIp,
    userAgent: reqMeta.userAgent,
    oldValueMasked: pending.oldValueMasked,
    newValueMasked: pending.newValueMasked,
    metadata: { method: pending.method, pendingChangeId: pending._id },
  });

  return { method: pending.method, appliedAt: now };
}

async function revokePaymentMethodChange(rawToken, reqMeta = {}) {
  const token = String(rawToken || "").trim();
  if (!token) throw new AppError("Revocation token is required.", StatusCodes.BAD_REQUEST);

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const pending = await PendingPaymentChange.findOne({ revokeTokenHash: tokenHash }).select("+revokeTokenHash");
  if (!pending) {
    throw new AppError("Invalid security revocation token.", StatusCodes.BAD_REQUEST);
  }

  const now = new Date();
  await PendingPaymentChange.updateMany(
    { status: "pending" },
    { $set: { status: "revoked", revokedAt: now } },
  );
  if (pending.status !== "revoked") {
    await PendingPaymentChange.updateOne(
      { _id: pending._id },
      { $set: { status: "revoked", revokedAt: now } },
    );
  }

  // Lock payment settings & owner accounts until security review clears it.
  await Settings.updateMany({}, { $set: { paymentSettingsLocked: true } });
  await User.updateMany(
    { role: "admin", "adminPermissions.canManagePaymentSettings": true },
    {
      $set: {
        paymentSettingsLocked: true,
        paymentSettingsLockedAt: now,
        paymentSettingsLockReason: `Security revocation triggered on ${pending.method} change request`,
      },
    },
  );
  settingsService.invalidateSettingsCache();

  await recordAuditLog({
    actor: pending.requestedBy,
    actorRole: "admin",
    actorEmail: pending.requestedByEmail,
    action: "payment_setting.revoked_and_locked",
    targetType: "PaymentSettings",
    targetId: String(pending._id),
    ip: reqMeta.ip || pending.requestedIp,
    userAgent: reqMeta.userAgent,
    oldValueMasked: pending.oldValueMasked,
    newValueMasked: pending.newValueMasked,
    note: "Admin clicked 'This wasn't me' security revocation link",
    metadata: { method: pending.method, previousStatus: pending.status },
  });

  return {
    revoked: true,
    locked: true,
    method: pending.method,
  };
}

module.exports = {
  MANUAL_METHOD_KEYS,
  ACCOUNT_TYPES,
  METHOD_LABELS,
  normalizeManualMethodNumber,
  formatPaymentNumberDisplay,
  formatSettingsForViewer,
  requestPaymentMethodChange,
  confirmPaymentMethodChange,
  revokePaymentMethodChange,
};
