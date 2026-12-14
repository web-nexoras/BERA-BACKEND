'use strict';

const asyncHandler = require('../../utils/asyncHandler');
const paymentService = require('./payment.service');
const env = require('../../config/env');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');
const { StatusCodes } = require('http-status-codes');

const getPaymentConfig = asyncHandler(async (req, res) => {
  const config = await paymentService.getPublicPaymentConfig();
  return successResponse(res, 'Payment configuration retrieved', config);
});

const getPaymentOriginOptions = (req) => {
  const originHeader = req.get('x-frontend-origin') || req.get('origin') || req.get('referer') || '';
  const host = req.get('host');
  const callbackBaseUrl = host ? `${req.protocol}://${host}` : env.APP_URL;
  return {
    returnOrigin: originHeader,
    callbackBaseUrl,
    gateway: req.body?.gateway,
    paymentChannel: req.body?.paymentChannel,
    providerCode: req.body?.providerCode,
    paymentMethodLabel: req.body?.paymentMethodLabel,
    idempotencyKey: req.get('idempotency-key') || req.body?.idempotencyKey,
  };
};

const initiatePayment = asyncHandler(async (req, res) => {
  const result = await paymentService.initiatePaymentForOrder(
    req.user.id,
    req.body.orderId,
    getPaymentOriginOptions(req),
  );
  return successResponse(res, 'Payment initiated', result);
});

const getCallbackPayload = (req) => ({ ...(req.query || {}), ...(req.body || {}) });

const sslcommerzSuccess = asyncHandler(async (req, res) => {
  const result = await paymentService.verifySSLCommerzPayment(getCallbackPayload(req));
  const orderId = result.order?._id;
  const orderNumber = result.order?.orderNumber;
  if (result.ok) {
    return res.redirect(
      paymentService.resolveFrontendRedirectUrl(result.payment, '/order/success', { orderId, orderNumber }),
    );
  }
  return res.redirect(
    paymentService.resolveFrontendRedirectUrl(result.payment, '/order/failed', {
      orderId,
      orderNumber,
      reason: result.reason,
    }),
  );
});

const sslcommerzFail = asyncHandler(async (req, res) => {
  const result = await paymentService.handleSSLCommerzFail(getCallbackPayload(req));
  const orderId = result.order?._id;
  const orderNumber = result.order?.orderNumber;
  return res.redirect(
    paymentService.resolveFrontendRedirectUrl(
      result.payment,
      result.ok ? '/order/success' : '/order/failed',
      { orderId, orderNumber },
    ),
  );
});

const sslcommerzCancel = asyncHandler(async (req, res) => {
  const result = await paymentService.handleSSLCommerzCancel(getCallbackPayload(req));
  const orderId = result.order?._id;
  const orderNumber = result.order?.orderNumber;
  return res.redirect(
    paymentService.resolveFrontendRedirectUrl(
      result.payment,
      result.ok ? '/order/success' : '/order/cancelled',
      { orderId, orderNumber },
    ),
  );
});

const sslcommerzIPN = asyncHandler(async (req, res) => {
  const result = await paymentService.verifySSLCommerzPayment(getCallbackPayload(req), { requireSignature: true });
  return successResponse(res, 'IPN processed', { verified: Boolean(result.ok), reason: result.reason });
});

const getMyTransactions = asyncHandler(async (req, res) => {
  const { payments, pagination } = await paymentService.getMyTransactions(req.user.id, req.query);
  return paginatedResponse(res, 'Transactions retrieved', payments, pagination);
});

const getAllTransactions = asyncHandler(async (req, res) => {
  const { payments, pagination } = await paymentService.getAllTransactions(req.query);
  return paginatedResponse(res, 'Transactions retrieved', payments, pagination);
});

const processRefund = asyncHandler(async (req, res) => {
  const payment = await paymentService.processRefund(req.body.orderId, req.body.amount, req.user.id);
  return successResponse(res, 'Refund processed', payment);
});

module.exports = { getPaymentConfig, initiatePayment, sslcommerzSuccess, sslcommerzFail, sslcommerzCancel, sslcommerzIPN, getMyTransactions, getAllTransactions, processRefund };
