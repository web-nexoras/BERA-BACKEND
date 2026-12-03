'use strict';

const asyncHandler = require('../../utils/asyncHandler');
const wishlistService = require('./wishlist.service');
const { successResponse } = require('../../utils/apiResponse');

const getWishlist = asyncHandler(async (req, res) => {
  const wishlist = await wishlistService.getWishlist(req.user.id);
  return successResponse(res, 'Wishlist retrieved', wishlist);
});

const addToWishlist = asyncHandler(async (req, res) => {
  const wishlist = await wishlistService.addToWishlist(req.user.id, req.body.productId);
  return successResponse(res, 'Added to wishlist', wishlist);
});

const removeFromWishlist = asyncHandler(async (req, res) => {
  const wishlist = await wishlistService.removeFromWishlist(req.user.id, req.params.productId);
  return successResponse(res, 'Removed from wishlist', wishlist);
});

const moveToCart = asyncHandler(async (req, res) => {
  const result = await wishlistService.moveToCart(
    req.user.id,
    req.params.productId,
    req.body.variantId,
    req.body.quantity,
  );
  return successResponse(res, 'Moved to cart', result);
});

const clearWishlist = asyncHandler(async (req, res) => {
  await wishlistService.clearWishlist(req.user.id);
  return successResponse(res, 'Wishlist cleared');
});

module.exports = {
  getWishlist,
  addToWishlist,
  removeFromWishlist,
  moveToCart,
  clearWishlist,
};
