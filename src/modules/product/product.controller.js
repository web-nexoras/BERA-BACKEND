'use strict';

const { StatusCodes } = require('http-status-codes');
const productService = require('./product.service');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const multer = require('multer');
const AppError = require('../../utils/AppError');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      return callback(new AppError('Images must be JPEG, PNG, or WebP', StatusCodes.BAD_REQUEST));
    }
    return callback(null, true);
  },
});

function uploadImagesMiddleware(req, res, next) {
  upload.array('images', 10)(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('Image exceeds the 5 MB size limit', 413));
    }
    if (error instanceof multer.MulterError) {
      return next(new AppError(error.message, StatusCodes.BAD_REQUEST));
    }
    return next(error);
  });
}

const getProducts = asyncHandler(async (req, res) => {
  const includeAllStatuses = ['admin', 'owner', 'staff'].includes(req.user?.role);
  const { products, pagination } = await productService.getProducts(req.query, { includeAllStatuses });
  return paginatedResponse(res, 'Products retrieved successfully', products, pagination);
});

const getProductById = asyncHandler(async (req, res) => {
  const includeAllStatuses = ['admin', 'owner', 'staff'].includes(req.user?.role);
  const product = await productService.getProductById(req.params.id, { includeAllStatuses });
  return successResponse(res, 'Product retrieved successfully', product);
});

const getFeaturedProducts = asyncHandler(async (req, res) => {
  const products = await productService.getFeaturedProducts();
  return successResponse(res, 'Featured products retrieved successfully', products);
});

const getNewArrivals = asyncHandler(async (req, res) => {
  const products = await productService.getNewArrivals();
  return successResponse(res, 'New arrivals retrieved successfully', products);
});

const getBestSellers = asyncHandler(async (req, res) => {
  const products = await productService.getBestSellers();
  return successResponse(res, 'Best sellers retrieved successfully', products);
});

const getRelatedProducts = asyncHandler(async (req, res) => {
  const products = await productService.getRelatedProducts(req.params.id, parseInt(req.query.limit) || 8);
  return successResponse(res, 'Related products retrieved successfully', products);
});

const createProduct = asyncHandler(async (req, res) => {
  const product = await productService.createProduct(req.body);
  return successResponse(res, 'Product created successfully', product, StatusCodes.CREATED);
});

const updateProduct = asyncHandler(async (req, res) => {
  const product = await productService.updateProduct(req.params.id, req.body);
  return successResponse(res, 'Product updated successfully', product);
});

const deleteProduct = asyncHandler(async (req, res) => {
  await productService.deleteProduct(req.params.id);
  return successResponse(res, 'Product deleted successfully');
});

const addVariants = asyncHandler(async (req, res) => {
  const variants = await productService.addVariants(req.params.id, req.body.variants, req.user.id);
  return successResponse(res, 'Variants added successfully', variants, StatusCodes.CREATED);
});

const updateVariant = asyncHandler(async (req, res) => {
  const variant = await productService.updateVariant(req.params.id, req.params.variantId, req.body);
  return successResponse(res, 'Variant updated successfully', variant);
});

const deleteVariant = asyncHandler(async (req, res) => {
  await productService.deleteVariant(req.params.id, req.params.variantId);
  return successResponse(res, 'Variant deleted successfully');
});

const uploadProductImages = [
  uploadImagesMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.files || req.files.length === 0) {
      return res.status(StatusCodes.BAD_REQUEST).json({ success: false, message: 'No images provided' });
    }
    const images = await productService.uploadProductImages(req.params.id, req.files);
    return successResponse(res, 'Images uploaded successfully', images);
  }),
];

const deleteProductImage = asyncHandler(async (req, res) => {
  await productService.deleteProductImage(req.params.id, req.params.imageId);
  return successResponse(res, 'Image deleted successfully');
});

const uploadSingleProductImageMiddleware = require('multer')({
  storage: require('multer').memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) cb(null, true);
    else cb(new (require('../../utils/AppError'))('Only JPEG, PNG, and WebP images are allowed', StatusCodes.BAD_REQUEST), false);
  },
}).single('image');

const updateProductStatus = asyncHandler(async (req, res) => {
  const product = await productService.updateProductStatus(req.params.id, req.body.status);
  return successResponse(res, 'Product status updated successfully', product);
});

const bulkDeleteProducts = asyncHandler(async (req, res) => {
  const result = await productService.bulkDeleteProducts(req.body.ids);
  return successResponse(res, `${result.deleted.length} product(s) deleted successfully`, result);
});

const reorderProductImages = asyncHandler(async (req, res) => {
  const images = await productService.reorderProductImages(
    req.params.id,
    req.body.imageIds,
    req.body.mainImageId,
  );
  return successResponse(res, 'Images reordered successfully', images);
});

const replaceProductImage = [
  uploadSingleProductImageMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.file) {
      return res.status(StatusCodes.BAD_REQUEST).json({ success: false, message: 'No replacement image provided' });
    }
    const images = await productService.replaceProductImage(req.params.id, req.params.imageId, req.file);
    return successResponse(res, 'Image replaced successfully', images);
  }),
];

module.exports = {
  getProducts,
  getProductById,
  getFeaturedProducts,
  getNewArrivals,
  getBestSellers,
  getRelatedProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  updateProductStatus,
  bulkDeleteProducts,
  addVariants,
  updateVariant,
  deleteVariant,
  uploadProductImages,
  deleteProductImage,
  reorderProductImages,
  replaceProductImage,
};
