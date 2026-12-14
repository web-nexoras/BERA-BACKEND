'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { StatusCodes } = require('http-status-codes');
const router = express.Router();
const paymentController = require('./payment.controller');
const env = require('../../config/env');
const { authenticate } = require('../../middlewares/authMiddleware');
const { isAdmin, isStaffOrAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  initPaymentSchema,
  paymentQuerySchema,
  refundSchema,
  submitManualPaymentSchema,
  correctTrxIdSchema,
  adminVerifyManualSchema,
} = require('./payment.validation');
const { orderIdParamSchema } = require('../order/order.validation');

const manualSubmissionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: { success: false, message: 'Too many payment submission attempts. Please wait 15 minutes.' },
});

function requireSslcommerzEnabled(req, res, next) {
  if (!env.PAYMENT_SSLCOMMERZ_ENABLED) {
    return res.status(StatusCodes.NOT_FOUND).json({
      success: false,
      message: `Route not found: ${req.method} ${req.originalUrl}`,
    });
  }
  return next();
}

router.get('/config', paymentController.getPaymentConfig);
router.post(
  '/manual/submit',
  authenticate,
  manualSubmissionLimiter,
  paymentController.parseOptionalScreenshot,
  validateBody(submitManualPaymentSchema),
  paymentController.submitManualPayment,
);
router.patch(
  '/manual/:orderId/correct',
  authenticate,
  manualSubmissionLimiter,
  validateParams(orderIdParamSchema),
  validateBody(correctTrxIdSchema),
  paymentController.correctManualTrxId,
);

router.post('/initiate', authenticate, requireSslcommerzEnabled, validateBody(initPaymentSchema), paymentController.initiatePayment);
router.get('/my-transactions', authenticate, validateQuery(paymentQuerySchema), paymentController.getMyTransactions);

// SSLCommerz callbacks (disabled with 404 when PAYMENT_SSLCOMMERZ_ENABLED=false)
router.all('/sslcommerz/success', requireSslcommerzEnabled, paymentController.sslcommerzSuccess);
router.all('/sslcommerz/fail', requireSslcommerzEnabled, paymentController.sslcommerzFail);
router.all('/sslcommerz/cancel', requireSslcommerzEnabled, paymentController.sslcommerzCancel);
router.post('/sslcommerz/ipn', requireSslcommerzEnabled, paymentController.sslcommerzIPN);

router.get('/admin/all', authenticate, isStaffOrAdmin, validateQuery(paymentQuerySchema), paymentController.getAllTransactions);
router.post(
  '/admin/:orderId/verify',
  authenticate,
  isStaffOrAdmin,
  validateParams(orderIdParamSchema),
  validateBody(adminVerifyManualSchema),
  paymentController.verifyManualPayment,
);
router.post('/admin/refund', authenticate, isAdmin, validateBody(refundSchema), paymentController.processRefund);

module.exports = router;
