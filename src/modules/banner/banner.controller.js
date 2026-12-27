'use strict';

const { StatusCodes } = require('http-status-codes');
const bannerService = require('./banner.service');
const { createBannerSchema, updateBannerSchema } = require('./banner.validation');
const { successResponse } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const AppError = require('../../utils/AppError');
const { createSingleImageMiddleware } = require('../../utils/uploadMiddleware');

const uploadBannerImageMiddleware = createSingleImageMiddleware({
  fieldName: 'image',
  maxBytes: 6 * 1024 * 1024,
});

function parseWithSchema(schema, body) {
  const parsed = schema.safeParse(body || {});
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    }));
    throw new AppError(errors[0]?.message || 'Validation failed', StatusCodes.BAD_REQUEST, errors);
  }
  return parsed.data;
}

const getPublicBanners = asyncHandler(async (_req, res) => {
  const data = await bannerService.getPublicBanners();
  return successResponse(res, 'Banners retrieved successfully', data);
});

const getAdminBanners = asyncHandler(async (req, res) => {
  const banners = await bannerService.getAdminBanners(req.query);
  return successResponse(res, 'Admin banners retrieved successfully', banners);
});

const createBanner = [
  uploadBannerImageMiddleware,
  asyncHandler(async (req, res) => {
    const data = parseWithSchema(createBannerSchema, req.body);
    const banner = await bannerService.createBanner(data, req.file);
    return successResponse(res, 'Banner uploaded successfully', banner, StatusCodes.CREATED);
  }),
];

const updateBanner = [
  uploadBannerImageMiddleware,
  asyncHandler(async (req, res) => {
    const data = parseWithSchema(updateBannerSchema, req.body);
    const banner = await bannerService.updateBanner(req.params.id, data, req.file || null);
    return successResponse(res, 'Banner updated successfully', banner);
  }),
];

const reorderBanners = asyncHandler(async (req, res) => {
  const banners = await bannerService.reorderBanners(req.body.orderedIds);
  return successResponse(res, 'Banner order updated', banners);
});

const deleteBanner = asyncHandler(async (req, res) => {
  await bannerService.deleteBanner(req.params.id);
  return successResponse(res, 'Banner deleted successfully');
});

module.exports = {
  getPublicBanners,
  getAdminBanners,
  createBanner,
  updateBanner,
  reorderBanners,
  deleteBanner,
};
