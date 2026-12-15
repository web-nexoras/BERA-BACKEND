'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const orderService = require('./order.service');
const codProtectionService = require('./codProtection.service');
const { getRequestAuditMeta } = require('../audit/auditLog.service');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');

const checkout = asyncHandler(async (req, res) => {
  const userId = req.user ? (req.user._id || req.user.id) : null;
  const host = req.get('host');
  const reqMeta = getRequestAuditMeta(req);
  const paymentOptions = {
    returnOrigin: req.get('x-frontend-origin') || req.get('origin') || req.get('referer') || '',
    callbackBaseUrl: host ? `${req.protocol}://${host}` : undefined,
    paymentChannel: req.body?.paymentChannel,
    providerCode: req.body?.providerCode,
    paymentMethodLabel: req.body?.paymentMethodLabel,
    idempotencyKey: req.get('idempotency-key') || req.body?.idempotencyKey,
    clientIp: reqMeta.ip,
    visitorId: req.get('x-visitor-id') || req.body?.visitorId || '',
    userRole: req.user?.role || '',
    userAgent: req.get('user-agent') || '',
  };
  const result = await orderService.checkout(userId, req.sessionId, req.body, paymentOptions);
  return successResponse(res, 'Order placed successfully', result, StatusCodes.CREATED);
});

const sendCodOtp = asyncHandler(async (req, res) => {
  const userId = req.user ? (req.user._id || req.user.id) : null;
  const data = await codProtectionService.sendCodPhoneOtp(userId, req.body.phone);
  return successResponse(res, 'COD verification OTP sent.', data);
});

const verifyCodOtp = asyncHandler(async (req, res) => {
  const userId = req.user ? (req.user._id || req.user.id) : null;
  const data = await codProtectionService.verifyCodPhoneOtp(userId, req.body.phone, req.body.code);
  return successResponse(res, 'Phone number verified for COD.', data);
});

const getMyOrders = asyncHandler(async (req, res) => {
  const { orders, pagination } = await orderService.getOrders(req.user.id, req.query);
  return paginatedResponse(res, 'Orders retrieved successfully', orders, pagination);
});

const getMyOrderById = asyncHandler(async (req, res) => {
  const order = await orderService.getOrderById(req.user.id, req.params.orderId);
  return successResponse(res, 'Order retrieved successfully', order);
});

const cancelMyOrder = asyncHandler(async (req, res) => {
  const order = await orderService.cancelOrder(req.user.id, req.params.orderId, req.body.reason);
  return successResponse(res, 'Order cancelled successfully', order);
});

const changePaymentMethod = asyncHandler(async (req, res) => {
  const order = await orderService.changePaymentMethod(
    req.user.id,
    req.params.orderId,
    req.body.paymentMethod,
    getRequestAuditMeta(req).ip,
  );
  return successResponse(res, 'Payment method updated.', order);
});

const softHideMyOrder = asyncHandler(async (req, res) => {
  const order = await orderService.softHideCustomerOrder(req.user.id, req.params.orderId);
  return successResponse(res, 'Order removed from your list.', order);
});

const deleteMyCancelledOrder = asyncHandler(async (req, res) => {
  const result = await orderService.deleteMyCancelledOrder(req.user.id, req.params.orderId, req.body.reason);
  return successResponse(res, 'Cancelled order deleted from your account.', result);
});

const getAllOrders = asyncHandler(async (req, res) => {
  const { orders, pagination } = await orderService.getAdminOrders(req.query);
  return paginatedResponse(res, 'Orders retrieved successfully', orders, pagination);
});

const getOrderById = asyncHandler(async (req, res) => {
  const order = await orderService.getAdminOrderById(req.params.orderId, req.user?.id);
  return successResponse(res, 'Order retrieved', order);
});

const updateOrderStatus = asyncHandler(async (req, res) => {
  const order = await orderService.updateOrderStatus(
    req.params.orderId,
    req.body.status,
    req.body.note,
    req.user.id,
  );
  return successResponse(res, 'Order status updated', order);
});

const archiveOrder = asyncHandler(async (req, res) => {
  const order = await orderService.archiveOrder(req.params.orderId, req.user.id, true);
  return successResponse(res, 'Order archived.', order);
});

const restoreOrder = asyncHandler(async (req, res) => {
  const order = await orderService.archiveOrder(req.params.orderId, req.user.id, false);
  return successResponse(res, 'Order restored from archive.', order);
});

const ownerDeleteOrder = asyncHandler(async (req, res) => {
  const result = await orderService.ownerPermanentDeleteOrder(
    req.params.orderId,
    req.user.id,
    req.body.reason,
    getRequestAuditMeta(req),
  );
  return successResponse(res, 'Unpaid order permanently deleted.', result);
});

const generateInvoice = asyncHandler(async (req, res) => {
  const invoice = await orderService.generateInvoice(req.params.orderId);
  return successResponse(res, 'Invoice generated', invoice);
});

const trackOrder = asyncHandler(async (req, res) => {
  const { orderNumber, phone, email } = req.query;
  const data = await orderService.trackOrder(orderNumber, phone, email);
  return successResponse(res, 'Order tracked successfully', data);
});

const getUnseenOrdersCount = asyncHandler(async (req, res) => {
  const data = await orderService.getUnseenOrdersCount();
  return successResponse(res, 'Unseen orders count retrieved', data);
});

const markOrderSeen = asyncHandler(async (req, res) => {
  const data = await orderService.markOrderAsSeen(req.params.orderId, req.user.id);
  return successResponse(res, 'Order marked as seen', data);
});

const markAllOrdersSeen = asyncHandler(async (req, res) => {
  const data = await orderService.markAllOrdersAsSeen(req.user.id);
  return successResponse(res, 'All orders marked as seen', data);
});

module.exports = {
  checkout,
  sendCodOtp,
  verifyCodOtp,
  getMyOrders,
  getMyOrderById,
  cancelMyOrder,
  changePaymentMethod,
  softHideMyOrder,
  deleteMyCancelledOrder,
  getAllOrders,
  getOrderById,
  updateOrderStatus,
  archiveOrder,
  restoreOrder,
  ownerDeleteOrder,
  generateInvoice,
  trackOrder,
  getUnseenOrdersCount,
  markOrderSeen,
  markAllOrdersSeen,
};
