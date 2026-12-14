'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const orderService = require('./order.service');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');

const checkout = asyncHandler(async (req, res) => {
  const userId = req.user ? (req.user._id || req.user.id) : null;
  const host = req.get('host');
  const paymentOptions = {
    returnOrigin: req.get('x-frontend-origin') || req.get('origin') || req.get('referer') || '',
    callbackBaseUrl: host ? `${req.protocol}://${host}` : undefined,
    paymentChannel: req.body?.paymentChannel,
    providerCode: req.body?.providerCode,
    paymentMethodLabel: req.body?.paymentMethodLabel,
    idempotencyKey: req.get('idempotency-key') || req.body?.idempotencyKey,
  };
  const result = await orderService.checkout(userId, req.sessionId, req.body, paymentOptions);
  return successResponse(res, 'Order placed successfully', result, StatusCodes.CREATED);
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

const getAllOrders = asyncHandler(async (req, res) => {
  const { orders, pagination } = await orderService.getAdminOrders(req.query);
  return paginatedResponse(res, 'Orders retrieved successfully', orders, pagination);
});

const getOrderById = asyncHandler(async (req, res) => {
  const order = await orderService.getAdminOrderById(req.params.orderId);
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
  getMyOrders,
  getMyOrderById,
  cancelMyOrder,
  getAllOrders,
  getOrderById,
  updateOrderStatus,
  generateInvoice,
  trackOrder,
  getUnseenOrdersCount,
  markOrderSeen,
  markAllOrdersSeen,
};
