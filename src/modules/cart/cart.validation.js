'use strict';

const { z } = require('zod');
const { objectId, requiredNumber } = require('../../utils/validation');

const itemQuantity = requiredNumber('Quantity', { int: true, positive: true, max: 100 });

const addToCartSchema = z.object({
  productId: objectId('productId'),
  variantId: objectId('variantId'),
  quantity: itemQuantity,
});

const updateCartItemSchema = z.object({
  quantity: itemQuantity,
});

const applyCouponSchema = z.object({
  code: z
    .string({ error: 'Coupon code is required' })
    .trim()
    .min(1, 'Coupon code cannot be empty')
    .max(50, 'Coupon code is too long')
    .toUpperCase(),
});

const removeCartItemSchema = z.object({
  variantId: objectId('variantId'),
});

module.exports = {
  addToCartSchema,
  updateCartItemSchema,
  applyCouponSchema,
  removeCartItemSchema,
};
