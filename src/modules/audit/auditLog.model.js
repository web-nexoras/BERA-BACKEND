"use strict";

const mongoose = require("mongoose");
const { Schema } = mongoose;

const auditLogSchema = new Schema(
  {
    actor: { type: Schema.Types.ObjectId, ref: "User", default: null },
    actorRole: { type: String, trim: true, default: "system" },
    actorEmail: { type: String, trim: true, lowercase: true, default: "" },
    action: { type: String, required: true, trim: true, maxlength: 120 },
    targetType: { type: String, required: true, trim: true, maxlength: 80 },
    targetId: { type: String, trim: true, default: "" },
    ip: { type: String, trim: true, default: "" },
    userAgent: { type: String, trim: true, maxlength: 300, default: "" },
    oldValueMasked: { type: Schema.Types.Mixed, default: null },
    newValueMasked: { type: Schema.Types.Mixed, default: null },
    note: { type: String, trim: true, maxlength: 1000, default: "" },
    metadata: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ actor: 1, createdAt: -1 });

// Enforce append-only immutability at the Mongoose layer.
const blockMutation = function blockMutation() {
  throw new Error("AuditLog entries are immutable and cannot be modified or deleted.");
};
for (const hook of ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne", "deleteOne", "deleteMany", "findOneAndDelete"]) {
  auditLogSchema.pre(hook, blockMutation);
}

module.exports = mongoose.model("AuditLog", auditLogSchema);
