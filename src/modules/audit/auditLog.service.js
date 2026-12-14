"use strict";

const AuditLog = require("./auditLog.model");
const logger = require("../../utils/logger");

function maskNumberValue(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length <= 5) return "****";
  return `${digits.slice(0, 3)}****${digits.slice(-3)}`;
}

function getRequestAuditMeta(req) {
  if (!req) return { ip: "", userAgent: "" };
  const forwarded = req.headers?.["x-forwarded-for"];
  const rawIp = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === "string"
      ? forwarded.split(",")[0].trim()
      : req.ip || "";
  return {
    ip: String(rawIp || "").slice(0, 80),
    userAgent: String(req.get?.("user-agent") || req.headers?.["user-agent"] || "").slice(0, 280),
  };
}

async function recordAuditLog({
  actor = null,
  actorRole = "system",
  actorEmail = "",
  action,
  targetType,
  targetId = "",
  ip = "",
  userAgent = "",
  oldValueMasked = null,
  newValueMasked = null,
  note = "",
  metadata = null,
}, options = {}) {
  try {
    const doc = await AuditLog.create(
      [{
        actor: actor?._id || actor?.id || actor || null,
        actorRole: actorRole || actor?.role || "system",
        actorEmail: actorEmail || actor?.email || "",
        action,
        targetType,
        targetId: targetId ? String(targetId) : "",
        ip,
        userAgent,
        oldValueMasked,
        newValueMasked,
        note,
        metadata,
      }],
      options.session ? { session: options.session } : undefined,
    );
    return doc[0];
  } catch (err) {
    logger.error("Failed to persist audit log", { action, targetType, err: err.message });
    if (options.strict) throw err;
    return null;
  }
}

module.exports = {
  recordAuditLog,
  maskNumberValue,
  getRequestAuditMeta,
};
