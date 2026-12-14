'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const adminController = require('./admin.controller');
const orderController = require('../order/order.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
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

// All admin routes require authentication + admin role
router.use(authenticate, isAdmin);

router.get('/orders/unseen-count', adminOrderBadgeLimiter, orderController.getUnseenOrdersCount);
router.patch('/orders/mark-all-seen', adminOrderBadgeLimiter, orderController.markAllOrdersSeen);
router.patch('/orders/:orderId/seen', adminOrderBadgeLimiter, validateParams(orderIdParamSchema), orderController.markOrderSeen);

router.get('/dashboard', adminController.getDashboardStats);
router.get('/dashboard/monthly-sales', validateQuery(monthlySalesQuerySchema), adminController.getMonthlySales);
router.get('/dashboard/recent-orders', validateQuery(limitOnlyQuerySchema), adminController.getRecentOrders);
router.get('/dashboard/best-sellers', validateQuery(limitOnlyQuerySchema), adminController.getBestSellers);

router.get('/reports/sales', validateQuery(salesReportQuerySchema), adminController.getSalesReport);
router.get('/reports/inventory', adminController.getInventoryReport);

router.get('/customers', validateQuery(customerQuerySchema), adminController.getCustomers);
router.get('/customers/:id', validateParams(customerIdParamSchema), adminController.getCustomerById);
router.put('/customers/:id/block', validateParams(customerIdParamSchema), adminController.blockCustomer);
router.put('/customers/:id/unblock', validateParams(customerIdParamSchema), adminController.unblockCustomer);

router.get('/settings', adminController.getSettings);
router.put('/settings', validateBody(updateSettingsSchema), adminController.updateSettings);

module.exports = router;
