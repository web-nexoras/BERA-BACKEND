'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const env = require('../../config/env');
const orderController = require('./order.controller');
const { authenticate, optionalAuth, attachSession } = require('../../middlewares/authMiddleware');
const { isAdmin, isStaffOrAdmin, canPermanentlyDeleteOrders } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  checkoutSchema,
  updateOrderStatusSchema,
  cancelOrderSchema,
  orderQuerySchema,
  orderIdParamSchema,
  trackOrderQuerySchema,
  codOtpSendSchema,
  codOtpVerifySchema,
  changePaymentMethodSchema,
  ownerDeleteOrderSchema,
} = require('./order.validation');

const router = express.Router();

const codOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: { success: false, message: 'Too many OTP requests. Please wait 15 minutes.' },
});

// Public tracking.
router.get('/track', validateQuery(trackOrderQuerySchema), orderController.trackOrder);

// Optional COD OTP.
router.post('/cod-otp/send', optionalAuth, codOtpLimiter, validateBody(codOtpSendSchema), orderController.sendCodOtp);
router.post('/cod-otp/verify', optionalAuth, codOtpLimiter, validateBody(codOtpVerifySchema), orderController.verifyCodOtp);

// Customer or guest checkout.
router.post('/checkout', optionalAuth, attachSession, validateBody(checkoutSchema), orderController.checkout);

// Customer routes.
router.get('/', authenticate, validateQuery(orderQuerySchema), orderController.getMyOrders);
router.get('/my/:orderId', authenticate, validateParams(orderIdParamSchema), orderController.getMyOrderById);
router.post(
  '/:orderId/cancel',
  authenticate,
  validateParams(orderIdParamSchema),
  validateBody(cancelOrderSchema),
  orderController.cancelMyOrder,
);
router.post(
  '/:orderId/change-payment-method',
  authenticate,
  validateParams(orderIdParamSchema),
  validateBody(changePaymentMethodSchema),
  orderController.changePaymentMethod,
);
router.patch(
  '/:orderId/hide',
  authenticate,
  validateParams(orderIdParamSchema),
  orderController.softHideMyOrder,
);
router.delete(
  '/:orderId',
  authenticate,
  validateParams(orderIdParamSchema),
  validateBody(ownerDeleteOrderSchema),
  orderController.deleteMyCancelledOrder,
);

// Admin routes.
router.get('/admin/all', authenticate, isStaffOrAdmin, validateQuery(orderQuerySchema), orderController.getAllOrders);
router.get('/admin/:orderId', authenticate, isStaffOrAdmin, validateParams(orderIdParamSchema), orderController.getOrderById);
router.put(
  '/admin/:orderId/status',
  authenticate,
  isStaffOrAdmin,
  validateParams(orderIdParamSchema),
  validateBody(updateOrderStatusSchema),
  orderController.updateOrderStatus,
);
router.patch(
  '/admin/:orderId/archive',
  authenticate,
  isAdmin,
  validateParams(orderIdParamSchema),
  orderController.archiveOrder,
);
router.patch(
  '/admin/:orderId/restore',
  authenticate,
  isAdmin,
  validateParams(orderIdParamSchema),
  orderController.restoreOrder,
);
router.delete(
  '/admin/:orderId',
  authenticate,
  canPermanentlyDeleteOrders,
  validateParams(orderIdParamSchema),
  validateBody(ownerDeleteOrderSchema),
  orderController.ownerDeleteOrder,
);
router.get(
  '/admin/:orderId/invoice',
  authenticate,
  isStaffOrAdmin,
  validateParams(orderIdParamSchema),
  orderController.generateInvoice,
);

module.exports = router;
