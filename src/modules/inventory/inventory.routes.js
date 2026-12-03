'use strict';

const express = require('express');
const inventoryController = require('./inventory.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  adjustStockSchema,
  inventoryQuerySchema,
  stockHistoryQuerySchema,
  variantIdParamSchema,
} = require('./inventory.validation');

const router = express.Router();

// All inventory routes require an authenticated admin
router.use(authenticate, isAdmin);

router.get('/', validateQuery(inventoryQuerySchema), inventoryController.getInventory);
router.get('/low-stock', inventoryController.getLowStockProducts);
router.get('/out-of-stock', inventoryController.getOutOfStockProducts);
router.post('/adjust', validateBody(adjustStockSchema), inventoryController.adjustStock);
router.get(
  '/:variantId/history',
  validateParams(variantIdParamSchema),
  validateQuery(stockHistoryQuerySchema),
  inventoryController.getStockHistory,
);

module.exports = router;
