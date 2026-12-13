'use strict';

const express = require('express');
const productController = require('./product.controller');
const { authenticate, optionalAuth } = require('../../middlewares/authMiddleware');
const { isAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams, validateQuery } = require('../../middlewares/validateMiddleware');
const {
  createProductSchema,
  updateProductSchema,
  addVariantsSchema,
  updateVariantSchema,
  productQuerySchema,
  productIdSchema,
  productIdOrSlugSchema,
  productVariantParamsSchema,
  productImageParamsSchema,
  statusToggleSchema,
  bulkDeleteProductsSchema,
  reorderImagesSchema,
} = require('./product.validation');

const router = express.Router();

// Public product discovery routes (admins also see draft/inactive products)
router.get('/', optionalAuth, validateQuery(productQuerySchema), productController.getProducts);
router.get('/featured', productController.getFeaturedProducts);
router.get('/new-arrivals', productController.getNewArrivals);
router.get('/best-sellers', productController.getBestSellers);
router.get('/:id', optionalAuth, validateParams(productIdOrSlugSchema), productController.getProductById);
router.get('/:id/related', validateParams(productIdOrSlugSchema), productController.getRelatedProducts);

// Admin product management routes
router.post('/bulk-delete', authenticate, isAdmin, validateBody(bulkDeleteProductsSchema), productController.bulkDeleteProducts);
router.post('/', authenticate, isAdmin, validateBody(createProductSchema), productController.createProduct);
router.patch(
  '/:id/status',
  authenticate,
  isAdmin,
  validateParams(productIdSchema),
  validateBody(statusToggleSchema),
  productController.updateProductStatus,
);
router.put(
  '/:id',
  authenticate,
  isAdmin,
  validateParams(productIdSchema),
  validateBody(updateProductSchema),
  productController.updateProduct,
);
router.delete('/:id', authenticate, isAdmin, validateParams(productIdSchema), productController.deleteProduct);

// Admin variant routes
router.post(
  '/:id/variants',
  authenticate,
  isAdmin,
  validateParams(productIdSchema),
  validateBody(addVariantsSchema),
  productController.addVariants,
);
router.put(
  '/:id/variants/:variantId',
  authenticate,
  isAdmin,
  validateParams(productVariantParamsSchema),
  validateBody(updateVariantSchema),
  productController.updateVariant,
);
router.delete(
  '/:id/variants/:variantId',
  authenticate,
  isAdmin,
  validateParams(productVariantParamsSchema),
  productController.deleteVariant,
);

// Admin image routes
router.post(
  '/:id/images',
  authenticate,
  isAdmin,
  validateParams(productIdSchema),
  productController.uploadProductImages,
);
router.put(
  '/:id/images/reorder',
  authenticate,
  isAdmin,
  validateParams(productIdSchema),
  validateBody(reorderImagesSchema),
  productController.reorderProductImages,
);
router.put(
  '/:id/images/:imageId',
  authenticate,
  isAdmin,
  validateParams(productImageParamsSchema),
  productController.replaceProductImage,
);
router.delete(
  '/:id/images/:imageId',
  authenticate,
  isAdmin,
  validateParams(productImageParamsSchema),
  productController.deleteProductImage,
);

module.exports = router;
