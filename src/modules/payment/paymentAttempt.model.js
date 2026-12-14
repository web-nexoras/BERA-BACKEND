"use strict";

const mongoose = require("mongoose");
const { Schema } = mongoose;

const paymentAttemptSchema = new Schema(
  {
    order: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    method: {
      type: String,
      enum: ["cod", "bkash", "nagad", "rocket", "sslcommerz"],
      required: true,
    },
    provider: {
      type: String,
      enum: ["cod", "bkash", "nagad", "rocket", "sslcommerz"],
      required: true,
    },
    paymentChannel: {
      type: String,
      enum: ["cod", "mobile_banking", "card"],
      default: "mobile_banking",
    },
    receivingNumber: { type: String, trim: true, default: "" },
    receivingNumberMasked: { type: String, trim: true, default: "" },
    receivingAccountType: { type: String, trim: true, default: "" },
    trxId: { type: String, trim: true, uppercase: true, default: null },
    senderNumber: { type: String, trim: true, default: "" },
    senderNumberMasked: { type: String, trim: true, default: "" },
    expectedAmount: { type: Number, required: true, min: 0 },
    receivedAmount: { type: Number, default: 0, min: 0 },
    balanceDue: { type: Number, default: 0, min: 0 },
    overpaidBy: { type: Number, default: 0, min: 0 },
    screenshotUrl: { type: String, trim: true, default: "" },
    screenshotPublicId: { type: String, trim: true, default: "" },
    status: {
      type: String,
      enum: [
        "initiated",
        "awaiting_verification",
        "partial",
        "paid",
        "overpaid",
        "rejected",
        "failed",
        "cancelled",
        "expired",
        "cod_pending",
        "cod_collected",
      ],
      default: "initiated",
    },
    isCorrection: { type: Boolean, default: false },
    correctionCount: { type: Number, default: 0, min: 0 },
    rejectionReason: { type: String, trim: true, default: "" },
    adminNote: { type: String, trim: true, default: "" },
    verifiedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    verifiedAt: { type: Date, default: null },
    submittedAt: { type: Date, default: Date.now },
    submittedIp: { type: String, trim: true, default: "" },
  },
  { timestamps: true, versionKey: false },
);

// Prevent duplicate manual TrxID reuse per provider under concurrency.
paymentAttemptSchema.index(
  { provider: 1, trxId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      trxId: { $type: "string" },
      provider: { $in: ["bkash", "nagad", "rocket"] },
    },
  },
);
paymentAttemptSchema.index({ order: 1, createdAt: -1 });
paymentAttemptSchema.index({ user: 1, createdAt: -1 });
paymentAttemptSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model("PaymentAttempt", paymentAttemptSchema);
