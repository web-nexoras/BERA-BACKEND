'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const couponService = require('./coupon.service');
const Cart = require('../cart/cart.model');
const AppError = require('../../utils/AppError');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');

const getCoupons = asyncHandler(async (req, res) => {
  const { coupons, pagination } = await couponService.getCoupons(req.query);
  return paginatedResponse(res, 'Coupons retrieved', coupons, pagination);
});

const getCouponById = asyncHandler(async (req, res) => {
  const coupon = await couponService.getCouponById(req.params.id);
  return successResponse(res, 'Coupon retrieved', coupon);
});

const createCoupon = asyncHandler(async (req, res) => {
  const coupon = await couponService.createCoupon(req.body);
  return successResponse(res, 'Coupon created', coupon, StatusCodes.CREATED);
});

const updateCoupon = asyncHandler(async (req, res) => {
  const coupon = await couponService.updateCoupon(req.params.id, req.body);
  return successResponse(res, 'Coupon updated', coupon);
});

const deleteCoupon = asyncHandler(async (req, res) => {
  await couponService.deleteCoupon(req.params.id);
  return successResponse(res, 'Coupon deleted');
});

const validateCoupon = asyncHandler(async (req, res) => {
  const { code } = req.body;
  const cart = await Cart.findOne({ user: req.user.id }).populate('items.product', 'category');
  if (!cart || cart.items.length === 0) {
    throw new AppError('Your cart is empty', StatusCodes.BAD_REQUEST);
  }
  const orderAmount = cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const result = await couponService.validateCoupon(code, req.user.id, orderAmount, cart.items);
  return successResponse(res, 'Coupon is valid', result);
});

module.exports = {
  getCoupons,
  getCouponById,
  createCoupon,
  updateCoupon,
  deleteCoupon,
  validateCoupon,
};
