"use strict";

const mongoose = require("mongoose");
const { Schema } = mongoose;

const pendingPaymentChangeSchema = new Schema(
  {
    requestedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    requestedByEmail: { type: String, trim: true, lowercase: true, required: true },
    requestedByName: { type: String, trim: true, default: "" },
    requestedIp: { type: String, trim: true, default: "" },
    method: { type: String, enum: ["bkash", "nagad", "rocket"], required: true },
    proposedConfig: {
      number: { type: String, default: "", trim: true },
      accountType: { type: String, enum: ["Personal", "PRA", "Merchant"], default: "Personal" },
      instructionsEn: { type: String, default: "", trim: true },
      instructionsBn: { type: String, default: "", trim: true },
      qrImageUrl: { type: String, default: "", trim: true },
      qrImagePublicId: { type: String, default: "", trim: true },
      enabled: { type: Boolean, default: false },
    },
    oldValueMasked: { type: Schema.Types.Mixed, default: null },
    newValueMasked: { type: Schema.Types.Mixed, default: null },
    confirmTokenHash: { type: String, required: true, unique: true, select: false },
    revokeTokenHash: { type: String, required: true, unique: true, select: false },
    status: {
      type: String,
      enum: ["pending", "confirmed", "revoked", "expired", "superseded"],
      default: "pending",
    },
    expiresAt: { type: Date, required: true },
    confirmedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

pendingPaymentChangeSchema.index({ status: 1, expiresAt: 1 });
pendingPaymentChangeSchema.index({ requestedBy: 1, createdAt: -1 });

module.exports = mongoose.model("PendingPaymentChange", pendingPaymentChangeSchema);
