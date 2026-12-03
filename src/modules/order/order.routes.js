'use strict';

const express = require('express');
const orderController = require('./order.controller');
const { authenticate, optionalAuth, attachSession } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  checkoutSchema,
  updateOrderStatusSchema,
  cancelOrderSchema,
  orderQuerySchema,
  orderIdParamSchema,
  trackOrderQuerySchema,
} = require('./order.validation');

const router = express.Router();

// Public guest-friendly order tracking
router.get('/track', validateQuery(trackOrderQuerySchema), orderController.trackOrder);

// Checkout (logged-in customer or guest session)
router.post('/checkout', optionalAuth, attachSession, validateBody(checkoutSchema), orderController.checkout);

// Customer routes
router.get('/', authenticate, validateQuery(orderQuerySchema), orderController.getMyOrders);
router.get('/my/:orderId', authenticate, validateParams(orderIdParamSchema), orderController.getMyOrderById);
router.post(
  '/:orderId/cancel',
  authenticate,
  validateParams(orderIdParamSchema),
  validateBody(cancelOrderSchema),
  orderController.cancelMyOrder,
);

// Admin routes
router.get('/admin/all', authenticate, isAdmin, validateQuery(orderQuerySchema), orderController.getAllOrders);
router.get('/admin/:orderId', authenticate, isAdmin, validateParams(orderIdParamSchema), orderController.getOrderById);
router.put(
  '/admin/:orderId/status',
  authenticate,
  isAdmin,
  validateParams(orderIdParamSchema),
  validateBody(updateOrderStatusSchema),
  orderController.updateOrderStatus,
);
router.get(
  '/admin/:orderId/invoice',
  authenticate,
  isAdmin,
  validateParams(orderIdParamSchema),
  orderController.generateInvoice,
);

module.exports = router;
