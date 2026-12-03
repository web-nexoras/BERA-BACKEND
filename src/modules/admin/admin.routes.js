'use strict';

const express = require('express');
const adminController = require('./admin.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  monthlySalesQuerySchema,
  limitOnlyQuerySchema,
  salesReportQuerySchema,
  customerQuerySchema,
  customerIdParamSchema,
  updateSettingsSchema,
} = require('./admin.validation');

const router = express.Router();

// All admin routes require authentication + admin role
router.use(authenticate, isAdmin);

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
