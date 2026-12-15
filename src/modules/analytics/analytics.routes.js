'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const analyticsController = require('./analytics.controller');
const { authenticate, optionalAuth } = require('../../middlewares/authMiddleware');
const { isStaffOrAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  trackEventSchema,
  overviewQuerySchema,
  visitorsQuerySchema,
  topProductsQuerySchema,
  productIdParamSchema,
} = require('./analytics.validation');
const env = require('../../config/env');

const router = express.Router();

const analyticsIngestLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: { success: false, message: 'Too many analytics events.' },
});

router.post(
  '/events',
  analyticsIngestLimiter,
  optionalAuth,
  validateBody(trackEventSchema),
  analyticsController.recordEvent,
);

router.get(
  '/admin/overview',
  authenticate,
  isStaffOrAdmin,
  validateQuery(overviewQuerySchema),
  analyticsController.getAdminOverview,
);

router.get('/admin/visitors', authenticate, isStaffOrAdmin, validateQuery(visitorsQuerySchema), analyticsController.getAdminVisitors);
router.get('/admin/top-products', authenticate, isStaffOrAdmin, validateQuery(topProductsQuerySchema), analyticsController.getAdminTopProducts);

router.get(
  '/admin/products/:productId',
  authenticate,
  isStaffOrAdmin,
  validateParams(productIdParamSchema),
  analyticsController.getAdminProductStats,
);

module.exports = router;
