"use strict";

const ORDER_STATUSES = Object.freeze({
  AWAITING_PAYMENT: "awaiting_payment",
  PENDING: "pending",
  CONFIRMED: "confirmed",
  PROCESSING: "processing",
  SHIPPED: "shipped",
  DELIVERED: "delivered",
  CANCELLED: "cancelled",
  EXPIRED: "expired",
  RETURN_REQUESTED: "return_requested",
  RETURNED: "returned",
});

const ORDER_STATUS_LIST = Object.freeze([
  ORDER_STATUSES.AWAITING_PAYMENT,
  ORDER_STATUSES.PENDING,
  ORDER_STATUSES.CONFIRMED,
  ORDER_STATUSES.PROCESSING,
  ORDER_STATUSES.SHIPPED,
  ORDER_STATUSES.DELIVERED,
  ORDER_STATUSES.CANCELLED,
  ORDER_STATUSES.EXPIRED,
  ORDER_STATUSES.RETURN_REQUESTED,
  ORDER_STATUSES.RETURNED,
]);

const ORDER_STATUS_LABELS = Object.freeze({
  awaiting_payment: "Awaiting Payment",
  pending: "Pending",
  confirmed: "Confirmed",
  processing: "Processing",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
  expired: "Expired",
  return_requested: "Return Requested",
  returned: "Returned",
});

const PAYMENT_STATUSES = Object.freeze({
  UNPAID: "unpaid",
  AWAITING_VERIFICATION: "awaiting_verification",
  PARTIAL: "partial",
  PAID: "paid",
  REJECTED: "rejected",
  FAILED: "failed",
  OVERPAID: "overpaid",
  COD_PENDING: "cod_pending",
  COD_COLLECTED: "cod_collected",
  PENDING: "pending", // legacy alias supported in transition checks
  REFUNDED: "refunded",
  PARTIAL_REFUND: "partial_refund",
});

const PAYMENT_STATUS_LIST = Object.freeze([
  PAYMENT_STATUSES.UNPAID,
  PAYMENT_STATUSES.AWAITING_VERIFICATION,
  PAYMENT_STATUSES.PARTIAL,
  PAYMENT_STATUSES.PAID,
  PAYMENT_STATUSES.REJECTED,
  PAYMENT_STATUSES.FAILED,
  PAYMENT_STATUSES.OVERPAID,
  PAYMENT_STATUSES.COD_PENDING,
  PAYMENT_STATUSES.COD_COLLECTED,
  PAYMENT_STATUSES.PENDING,
  PAYMENT_STATUSES.REFUNDED,
  PAYMENT_STATUSES.PARTIAL_REFUND,
]);

const PAYMENT_STATUS_LABELS = Object.freeze({
  unpaid: "Unpaid",
  awaiting_verification: "Awaiting Verification",
  partial: "Partial",
  paid: "Paid",
  rejected: "Rejected",
  failed: "Failed",
  overpaid: "Overpaid",
  cod_pending: "COD Pending",
  cod_collected: "COD Collected",
  pending: "Pending",
  refunded: "Refunded",
  partial_refund: "Partial Refund",
});

const PAYMENT_METHODS = Object.freeze(["cod", "bkash", "nagad", "rocket", "sslcommerz"]);
const MANUAL_PAYMENT_METHODS = Object.freeze(["bkash", "nagad", "rocket"]);

const ORDER_STATUS_TRANSITIONS = Object.freeze({
  awaiting_payment: ["pending", "confirmed", "cancelled", "expired"],
  pending: ["confirmed", "processing", "cancelled", "expired"],
  confirmed: ["processing", "shipped", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered", "returned"],
  delivered: ["return_requested", "returned"],
  return_requested: ["delivered", "returned"],
  cancelled: [],
  expired: [],
  returned: [],
});

const PAYMENT_STATUS_TRANSITIONS = Object.freeze({
  unpaid: ["awaiting_verification", "paid", "rejected", "failed", "overpaid", "cod_pending"],
  pending: ["awaiting_verification", "paid", "partial", "rejected", "failed", "overpaid", "cod_pending", "cod_collected"],
  awaiting_verification: ["paid", "partial", "rejected", "failed", "overpaid", "awaiting_verification"],
  partial: ["awaiting_verification", "paid", "overpaid", "rejected"],
  rejected: ["awaiting_verification", "unpaid", "cod_pending", "paid", "overpaid"],
  failed: ["awaiting_verification", "unpaid", "cod_pending", "paid", "overpaid"],
  paid: ["refunded", "partial_refund"],
  overpaid: ["paid", "refunded", "partial_refund"],
  cod_pending: ["cod_collected", "paid", "failed", "awaiting_verification", "unpaid"],
  cod_collected: ["refunded", "partial_refund"],
  refunded: [],
  partial_refund: ["refunded"],
});

const FULFILMENT_GATED_ORDER_STATUSES = Object.freeze(["confirmed", "processing", "shipped", "delivered"]);
const SETTLED_PAYMENT_STATUSES = Object.freeze(["paid", "overpaid", "cod_collected"]);
const NON_DELETABLE_ORDER_STATUSES = Object.freeze(["shipped", "delivered", "return_requested", "returned"]);
const STOCK_RELEASABLE_STATUSES = Object.freeze(["cancelled", "expired", "rejected"]);

function isFulfilmentAllowed({ paymentMethod, paymentStatus }) {
  if (paymentMethod === "cod") return true;
  return paymentStatus === "paid" || paymentStatus === "overpaid";
}

function isOrderSettledPayment({ paymentStatus }) {
  return SETTLED_PAYMENT_STATUSES.includes(paymentStatus);
}

function isPermanentDeleteBlocked(order) {
  if (!order) return true;
  if (SETTLED_PAYMENT_STATUSES.includes(order.paymentStatus)) return true;
  if (NON_DELETABLE_ORDER_STATUSES.includes(order.orderStatus)) return true;
  if (Number(order.receivedAmount || 0) > 0) return true;
  return false;
}

function canTransitionOrderStatus(fromStatus, toStatus, context = {}) {
  if (!fromStatus || !toStatus) {
    return { allowed: false, reason: "Order status is required." };
  }
  if (fromStatus === toStatus) {
    return { allowed: false, reason: `Order is already ${ORDER_STATUS_LABELS[toStatus] || toStatus}.` };
  }
  const allowedTargets = ORDER_STATUS_TRANSITIONS[fromStatus] || [];
  if (!allowedTargets.includes(toStatus)) {
    return {
      allowed: false,
      reason: `Invalid order status transition: ${fromStatus} -> ${toStatus}`,
    };
  }
  if (FULFILMENT_GATED_ORDER_STATUSES.includes(toStatus) && !isFulfilmentAllowed(context)) {
    return {
      allowed: false,
      reason: "Prepaid order payment must be verified (Paid/Overpaid) before confirming or shipping.",
    };
  }
  return { allowed: true };
}

function canTransitionPaymentStatus(fromStatus, toStatus) {
  if (!fromStatus || !toStatus) {
    return { allowed: false, reason: "Payment status is required." };
  }
  const allowedTargets = PAYMENT_STATUS_TRANSITIONS[fromStatus] || [];
  if (!allowedTargets.includes(toStatus)) {
    return {
      allowed: false,
      reason: `Invalid payment status transition: ${fromStatus} -> ${toStatus}`,
    };
  }
  return { allowed: true };
}

module.exports = {
  ORDER_STATUSES,
  ORDER_STATUS_LIST,
  ORDER_STATUS_LABELS,
  PAYMENT_STATUSES,
  PAYMENT_STATUS_LIST,
  PAYMENT_STATUS_LABELS,
  PAYMENT_METHODS,
  MANUAL_PAYMENT_METHODS,
  ORDER_STATUS_TRANSITIONS,
  PAYMENT_STATUS_TRANSITIONS,
  FULFILMENT_GATED_ORDER_STATUSES,
  SETTLED_PAYMENT_STATUSES,
  NON_DELETABLE_ORDER_STATUSES,
  STOCK_RELEASABLE_STATUSES,
  isFulfilmentAllowed,
  isOrderSettledPayment,
  isPermanentDeleteBlocked,
  canTransitionOrderStatus,
  canTransitionPaymentStatus,
};
