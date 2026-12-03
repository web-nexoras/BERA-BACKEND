'use strict';

const { z } = require('zod');
const { objectId, requiredNumber } = require('../../utils/validation');

const addToWishlistSchema = z.object({
  productId: objectId('productId'),
});

const wishlistItemParamsSchema = z.object({
  productId: objectId('productId'),
});

const moveToCartSchema = z.object({
  variantId: objectId('variantId'),
  quantity: requiredNumber('Quantity', { int: true, positive: true, max: 100 }).default(1),
});

module.exports = {
  addToWishlistSchema,
  wishlistItemParamsSchema,
  moveToCartSchema,
};
