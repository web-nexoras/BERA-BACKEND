'use strict';

const multer = require('multer');
const userService = require('./user.service');
const { successResponse } = require('../../utils/apiResponse');
const asyncHandler = require('../../utils/asyncHandler');
const AppError = require('../../utils/AppError');
const { StatusCodes } = require('http-status-codes');

const uploadAvatarMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new AppError('Only JPEG, PNG, and WebP images are allowed', StatusCodes.BAD_REQUEST), false);
  },
}).single('avatar');

const getProfile = asyncHandler(async (req, res) => {
  const user = await userService.getProfile(req.user.id);
  return successResponse(res, 'Profile retrieved successfully', user);
});

const updateProfile = asyncHandler(async (req, res) => {
  const user = await userService.updateProfile(req.user.id, req.body);
  return successResponse(res, 'Profile updated successfully', user);
});

const uploadAvatar = [
  uploadAvatarMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new AppError('Please select an image file to upload', StatusCodes.BAD_REQUEST);
    }
    const user = await userService.uploadAvatar(req.user.id, req.file);
    return successResponse(res, 'Avatar uploaded successfully', user);
  }),
];

const removeAvatar = asyncHandler(async (req, res) => {
  const user = await userService.removeAvatar(req.user.id);
  return successResponse(res, 'Avatar removed successfully', user);
});

const getAddresses = asyncHandler(async (req, res) => {
  const addresses = await userService.getAddresses(req.user.id);
  return successResponse(res, 'Addresses retrieved successfully', addresses);
});

const addAddress = asyncHandler(async (req, res) => {
  const address = await userService.addAddress(req.user.id, req.body);
  return successResponse(res, 'Address added successfully', address, StatusCodes.CREATED);
});

const updateAddress = asyncHandler(async (req, res) => {
  const address = await userService.updateAddress(req.user.id, req.params.addressId, req.body);
  return successResponse(res, 'Address updated successfully', address);
});

const deleteAddress = asyncHandler(async (req, res) => {
  await userService.deleteAddress(req.user.id, req.params.addressId);
  return successResponse(res, 'Address deleted successfully');
});

const setDefaultAddress = asyncHandler(async (req, res) => {
  const address = await userService.setDefaultAddress(req.user.id, req.params.addressId);
  return successResponse(res, 'Default address set successfully', address);
});

module.exports = { getProfile, updateProfile, uploadAvatar, removeAvatar, getAddresses, addAddress, updateAddress, deleteAddress, setDefaultAddress };
