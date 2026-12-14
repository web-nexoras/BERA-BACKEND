"use strict";

const mongoose = require("mongoose");
const { PAYMENT_METHODS } = require("../../constants/orderStateMachine");
const { Schema } = mongoose;

const maskedCardSchema = new Schema(
  {
    last4: { type: String, trim: true, maxlength: 4 },
    brand: { type: String, trim: true, maxlength: 60 },
  },
  { _id: false },
);

const paymentSchema = new Schema(
  {
    order: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "Order reference is required"],
    },
    user: { type: Schema.Types.ObjectId, ref: "User" },
    transactionId: { type: String, trim: true }, // SSLCommerz tran_id or COD reference
    valId: { type: String, trim: true },
    gateway: { type: String, default: null, trim: true },
    method: {
      type: String,
      enum: {
        values: PAYMENT_METHODS,
        message: "Invalid payment method",
      },
      required: [true, "Payment method is required"],
    },
    paymentChannel: {
      type: String,
      enum: ["cod", "mobile_banking", "card"],
      default: null,
    },
    paymentMethodLabel: { type: String, trim: true, default: "" },
    idempotencyKey: { type: String, trim: true },
    maskedCard: { type: maskedCardSchema, default: undefined },
    amount: {
      type: Number,
      required: [true, "Payment amount is required"],
      min: [0, "Amount cannot be negative"],
    },
    currency: { type: String, default: "BDT", uppercase: true, trim: true },
    status: {
      type: String,
      enum: {
        values: ["pending", "completed", "failed", "cancelled", "refunded"],
        message: "Invalid payment status",
      },
      default: "pending",
    },
    gatewayResponse: { type: Schema.Types.Mixed, default: null }, // sanitized gateway callback metadata (never raw PAN/CVC/expiry)
    refundAmount: { type: Number, default: 0, min: 0 },
    refundStatus: {
      type: String,
      enum: ['none', 'pending', 'partial', 'refunded'],
      default: 'none',
    },
    refundedAt: { type: Date },
    paidAt: { type: Date },
  },
  { timestamps: true, versionKey: false },
);

paymentSchema.index({ order: 1 });
paymentSchema.index({ user: 1 });
paymentSchema.index({ transactionId: 1 });
paymentSchema.index({ valId: 1 }, { unique: true, sparse: true });
paymentSchema.index({ order: 1, idempotencyKey: 1 }, { unique: true, sparse: true });
paymentSchema.index({ status: 1 });

const Payment = mongoose.model("Payment", paymentSchema);
module.exports = Payment;
