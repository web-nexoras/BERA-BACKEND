'use strict';

const multer = require('multer');
const asyncHandler = require('../../utils/asyncHandler');
const paymentService = require('./payment.service');
const manualPaymentService = require('./manualPayment.service');
const { getRequestAuditMeta } = require('../audit/auditLog.service');
const env = require('../../config/env');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');
const AppError = require('../../utils/AppError');
const { StatusCodes } = require('http-status-codes');

const uploadScreenshotMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
}).single('screenshot');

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

const parseOptionalScreenshot = (req, res, next) => {
  if (!req.is('multipart/form-data')) return next();
  return uploadScreenshotMiddleware(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError('Payment screenshot must not exceed 2 MB.', StatusCodes.BAD_REQUEST));
      }
      return next(new AppError(err.message || 'Invalid screenshot upload.', StatusCodes.BAD_REQUEST));
    }
    return next();
  });
};

const submitManualPayment = asyncHandler(async (req, res) => {
  const result = await manualPaymentService.submitManualPayment({
    userId: req.user.id,
    orderId: req.body.orderId,
    provider: req.body.provider,
    trxId: req.body.trxId,
    senderNumber: req.body.senderNumber,
    screenshotBuffer: req.file?.buffer || null,
    reqMeta: getRequestAuditMeta(req),
  });
  return successResponse(res, 'Payment submitted and awaiting team verification.', result, StatusCodes.CREATED);
});

const correctManualTrxId = asyncHandler(async (req, res) => {
  const result = await manualPaymentService.correctManualTrxId({
    userId: req.user.id,
    orderId: req.params.orderId,
    trxId: req.body.trxId,
    reqMeta: getRequestAuditMeta(req),
  });
  return successResponse(res, 'Transaction ID updated cleanly.', result);
});

const verifyManualPayment = asyncHandler(async (req, res) => {
  const result = await manualPaymentService.verifyManualPaymentByAdmin({
    adminId: req.user.id,
    orderId: req.params.orderId,
    action: req.body.action,
    receivedAmount: req.body.receivedAmount,
    rejectionReason: req.body.rejectionReason,
    adminNote: req.body.adminNote,
    reqMeta: getRequestAuditMeta(req),
  });
  return successResponse(res, 'Payment verification recorded.', result);
});

module.exports = {
  getPaymentConfig,
  initiatePayment,
  sslcommerzSuccess,
  sslcommerzFail,
  sslcommerzCancel,
  sslcommerzIPN,
  getMyTransactions,
  getAllTransactions,
  processRefund,
  parseOptionalScreenshot,
  submitManualPayment,
  correctManualTrxId,
  verifyManualPayment,
};
