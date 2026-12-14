'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const adminController = require('./admin.controller');
const orderController = require('../order/order.controller');
const { authenticate, optionalAuth } = require('../../middlewares/authMiddleware');
const { isAdmin, isStaffOrAdmin, canManagePaymentSettings } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const { orderIdParamSchema } = require('../order/order.validation');
const env = require('../../config/env');
const {
  monthlySalesQuerySchema,
  limitOnlyQuerySchema,
  salesReportQuerySchema,
  customerQuerySchema,
  customerIdParamSchema,
  updateSettingsSchema,
  paymentMethodParamSchema,
} = require('./admin.validation');

const router = express.Router();

const adminOrderBadgeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: { success: false, message: 'Too many order badge requests, please slow down.' },
});

const paymentSecurityLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: { success: false, message: 'Too many payment settings requests. Please wait 15 minutes.' },
});

// Token-authenticated email link endpoints (single-use / cryptographic SHA-256 tokens)
router.get('/payment-settings/confirm', paymentSecurityLimiter, optionalAuth, adminController.confirmPaymentMethodChange);
router.post('/payment-settings/confirm', paymentSecurityLimiter, optionalAuth, adminController.confirmPaymentMethodChange);
router.get('/payment-settings/revoke', paymentSecurityLimiter, optionalAuth, adminController.revokePaymentMethodChange);
router.post('/payment-settings/revoke', paymentSecurityLimiter, optionalAuth, adminController.revokePaymentMethodChange);

// Admin routes (per-endpoint capabilities further restricted below)
router.use(authenticate, isStaffOrAdmin);

router.post(
  '/payment-settings/:method',
  canManagePaymentSettings,
  paymentSecurityLimiter,
  validateParams(paymentMethodParamSchema),
  adminController.requestPaymentMethodChange,
);
router.get('/payment-settings/audit-logs', canManagePaymentSettings, adminController.getPaymentAuditLogs);

router.get('/orders/unseen-count', adminOrderBadgeLimiter, orderController.getUnseenOrdersCount);
router.patch('/orders/mark-all-seen', adminOrderBadgeLimiter, orderController.markAllOrdersSeen);
router.patch('/orders/:orderId/seen', adminOrderBadgeLimiter, validateParams(orderIdParamSchema), orderController.markOrderSeen);

router.get('/dashboard', isAdmin, adminController.getDashboardStats);
router.get('/dashboard/monthly-sales', isAdmin, validateQuery(monthlySalesQuerySchema), adminController.getMonthlySales);
router.get('/dashboard/recent-orders', isAdmin, validateQuery(limitOnlyQuerySchema), adminController.getRecentOrders);
router.get('/dashboard/best-sellers', isAdmin, validateQuery(limitOnlyQuerySchema), adminController.getBestSellers);

router.get('/reports/sales', isAdmin, validateQuery(salesReportQuerySchema), adminController.getSalesReport);
router.get('/reports/inventory', isAdmin, adminController.getInventoryReport);

router.get('/customers', isAdmin, validateQuery(customerQuerySchema), adminController.getCustomers);
router.get('/customers/:id', isAdmin, validateParams(customerIdParamSchema), adminController.getCustomerById);
router.put('/customers/:id/block', isAdmin, validateParams(customerIdParamSchema), adminController.blockCustomer);
router.put('/customers/:id/unblock', isAdmin, validateParams(customerIdParamSchema), adminController.unblockCustomer);

router.get('/settings', adminController.getSettings);
router.put('/settings', isAdmin, validateBody(updateSettingsSchema), adminController.updateSettings);

module.exports = router;
