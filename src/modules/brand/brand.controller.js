'use strict';

const { StatusCodes } = require('http-status-codes');
const brandService = require('./brand.service');
const { successResponse } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const AppError = require('../../utils/AppError');
const { createSingleImageMiddleware } = require('../../utils/uploadMiddleware');

const uploadBrandLogoMiddleware = createSingleImageMiddleware({ fieldName: 'logo', maxBytes: 5 * 1024 * 1024 });

const getBrands = asyncHandler(async (req, res) => {
  const brands = await brandService.getBrands({
    ...req.query,
    includeInactive: req.query.includeInactive === true && req.user?.role === 'admin',
  });
  return successResponse(res, 'Brands retrieved successfully', brands);
});

const getBrandById = asyncHandler(async (req, res) => {
  const brand = await brandService.getBrandById(req.params.id);
  return successResponse(res, 'Brand retrieved successfully', brand);
});

const createBrand = asyncHandler(async (req, res) => {
  const brand = await brandService.createBrand(req.body);
  return successResponse(res, 'Brand created successfully', brand, StatusCodes.CREATED);
});

const updateBrand = asyncHandler(async (req, res) => {
  const brand = await brandService.updateBrand(req.params.id, req.body);
  return successResponse(res, 'Brand updated successfully', brand);
});

const deleteBrand = asyncHandler(async (req, res) => {
  await brandService.deleteBrand(req.params.id);
  return successResponse(res, 'Brand deleted successfully');
});

const uploadBrandLogo = [
  uploadBrandLogoMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new AppError('Please select a brand logo image to upload', StatusCodes.BAD_REQUEST);
    }
    const brand = await brandService.uploadBrandLogo(req.params.id, req.file);
    return successResponse(res, 'Brand logo uploaded successfully', brand);
  }),
];

const removeBrandLogo = asyncHandler(async (req, res) => {
  const brand = await brandService.removeBrandLogo(req.params.id);
  return successResponse(res, 'Brand logo removed successfully', brand);
});

module.exports = { getBrands, getBrandById, createBrand, updateBrand, deleteBrand, uploadBrandLogo, removeBrandLogo };
