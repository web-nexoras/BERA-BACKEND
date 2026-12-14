"use strict";

const mongoose = require("mongoose");
const { Schema } = mongoose;

const otpVerificationSchema = new Schema(
  {
    purpose: {
      type: String,
      enum: ["cod_first_order", "owner_action"],
      required: true,
    },
    phone: { type: String, trim: true, required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    codeHash: { type: String, required: true, select: false },
    attempts: { type: Number, default: 0, min: 0 },
    maxAttempts: { type: Number, default: 5, min: 1 },
    verifiedAt: { type: Date, default: null },
    verifiedForOrderId: { type: Schema.Types.ObjectId, ref: "Order", default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false },
);

otpVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
otpVerificationSchema.index({ phone: 1, purpose: 1, createdAt: -1 });
otpVerificationSchema.index({ user: 1, purpose: 1, createdAt: -1 });

module.exports = mongoose.model("OtpVerification", otpVerificationSchema);
