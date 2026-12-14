'use strict';

const express = require('express');
const router = express.Router();
const paymentController = require('./payment.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateQuery } = require('../../middlewares/validateMiddleware');
const { initPaymentSchema, paymentQuerySchema, refundSchema } = require('./payment.validation');

router.get('/config', paymentController.getPaymentConfig);
router.post('/initiate', authenticate, validateBody(initPaymentSchema), paymentController.initiatePayment);
router.get('/my-transactions', authenticate, validateQuery(paymentQuerySchema), paymentController.getMyTransactions);

// SSLCommerz callbacks (no auth - called by SSLCommerz servers / browser redirects)
router.all('/sslcommerz/success', paymentController.sslcommerzSuccess);
router.all('/sslcommerz/fail', paymentController.sslcommerzFail);
router.all('/sslcommerz/cancel', paymentController.sslcommerzCancel);
router.post('/sslcommerz/ipn', paymentController.sslcommerzIPN);

router.get('/admin/all', authenticate, isAdmin, validateQuery(paymentQuerySchema), paymentController.getAllTransactions);
router.post('/admin/refund', authenticate, isAdmin, validateBody(refundSchema), paymentController.processRefund);

module.exports = router;
