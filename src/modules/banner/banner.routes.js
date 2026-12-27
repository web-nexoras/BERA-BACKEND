'use strict';

const express = require('express');
const bannerController = require('./banner.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams } = require('../../middlewares/validateMiddleware');
const { bannerIdParamSchema, reorderBannersSchema } = require('./banner.validation');

const router = express.Router();

// Public storefront endpoint
router.get('/', bannerController.getPublicBanners);

// Admin banner management endpoints
router.get('/admin', authenticate, isAdmin, bannerController.getAdminBanners);
router.post('/', authenticate, isAdmin, bannerController.createBanner);
router.patch('/reorder', authenticate, isAdmin, validateBody(reorderBannersSchema), bannerController.reorderBanners);
router.put('/:id', authenticate, isAdmin, validateParams(bannerIdParamSchema), bannerController.updateBanner);
router.delete('/:id', authenticate, isAdmin, validateParams(bannerIdParamSchema), bannerController.deleteBanner);

module.exports = router;
