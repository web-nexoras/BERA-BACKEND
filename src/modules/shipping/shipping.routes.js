'use strict';

const express = require('express');
const shippingController = require('./shipping.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  createZoneSchema,
  updateZoneSchema,
  zoneIdParamSchema,
  getChargeSchema,
} = require('./shipping.validation');

const router = express.Router();

// Public routes.
router.get('/zones', shippingController.getShippingZones);
router.get('/charge', validateQuery(getChargeSchema), shippingController.getShippingCharge);

// Admin routes.
router.post('/zones', authenticate, isAdmin, validateBody(createZoneSchema), shippingController.createZone);
router.put(
  '/zones/:id',
  authenticate,
  isAdmin,
  validateParams(zoneIdParamSchema),
  validateBody(updateZoneSchema),
  shippingController.updateZone,
);
router.delete(
  '/zones/:id',
  authenticate,
  isAdmin,
  validateParams(zoneIdParamSchema),
  shippingController.deleteZone,
);

module.exports = router;
