'use strict';

const { StatusCodes } = require('http-status-codes');
const categoryService = require('./category.service');
const { successResponse } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const AppError = require('../../utils/AppError');
const { createSingleImageMiddleware } = require('../../utils/uploadMiddleware');

const uploadCategoryImageMiddleware = createSingleImageMiddleware({ fieldName: 'image', maxBytes: 5 * 1024 * 1024 });

const getCategories = asyncHandler(async (req, res) => {
  const categories = await categoryService.getCategories({
    ...req.query,
    includeInactive: req.query.includeInactive === true && req.user?.role === 'admin',
  });
  return successResponse(res, 'Categories retrieved successfully', categories);
});

const getCategoryTree = asyncHandler(async (req, res) => {
  const tree = await categoryService.getCategoryTree();
  return successResponse(res, 'Category tree retrieved successfully', tree);
});

const getCategoryById = asyncHandler(async (req, res) => {
  const category = await categoryService.getCategoryById(req.params.id);
  return successResponse(res, 'Category retrieved successfully', category);
});

const createCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.createCategory(req.body);
  return successResponse(res, 'Category created successfully', category, StatusCodes.CREATED);
});

const updateCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.updateCategory(req.params.id, req.body);
  return successResponse(res, 'Category updated successfully', category);
});

const deleteCategory = asyncHandler(async (req, res) => {
  await categoryService.deleteCategory(req.params.id);
  return successResponse(res, 'Category deleted successfully');
});

const uploadCategoryImage = [
  uploadCategoryImageMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new AppError('Please select a category image file to upload', StatusCodes.BAD_REQUEST);
    }
    const category = await categoryService.uploadCategoryImage(req.params.id, req.file);
    return successResponse(res, 'Category image uploaded successfully', category);
  }),
];

const removeCategoryImage = asyncHandler(async (req, res) => {
  const category = await categoryService.removeCategoryImage(req.params.id);
  return successResponse(res, 'Category image removed successfully', category);
});

module.exports = {
  getCategories,
  getCategoryTree,
  getCategoryById,
  createCategory,
  updateCategory,
  deleteCategory,
  uploadCategoryImage,
  removeCategoryImage,
};
