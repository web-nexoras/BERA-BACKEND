'use strict';

const { z } = require('zod');
const { objectId, requiredEnum, requiredNumber, requireAtLeastOneField } = require('../../utils/validation');

const futureIsoDate = z
  .string({ error: 'Expiry date is required' })
  .datetime({ message: 'expiresAt must be a valid ISO 8601 date-time string' })
  .refine((value) => new Date(value) > new Date(), {
    message: 'Expiry date must be in the future',
  });

const createCouponSchema = z
  .object({
    code: z
      .string({ error: 'Coupon code is required' })
      .trim()
      .min(2, 'Code must be at least 2 characters')
      .max(50, 'Code cannot exceed 50 characters')
      .toUpperCase(),
    type: requiredEnum(
      ['percentage', 'fixed'],
      'Coupon type is required',
      'Type must be "percentage" or "fixed"',
    ),
    value: requiredNumber('Value', { positive: true }),
    minimumOrderAmount: z
      .number()
      .min(0, 'Minimum order amount cannot be negative')
      .optional()
      .default(0),
    maximumDiscount: z
      .number()
      .positive('Maximum discount must be positive')
      .optional()
      .nullable(),
    expiresAt: futureIsoDate,
    usageLimit: z
      .number()
      .int('Usage limit must be an integer')
      .positive('Usage limit must be positive')
      .optional()
      .nullable(),
    isFirstOrderOnly: z.boolean().optional().default(false),
    applicableCategories: z.array(objectId('category ID')).optional().default([]),
    applicableProducts: z.array(objectId('product ID')).optional().default([]),
  })
  .refine((data) => !(data.type === 'percentage' && data.value > 100), {
    message: 'Percentage value cannot exceed 100',
    path: ['value'],
  });

const updateCouponSchema = requireAtLeastOneField(
  z.object({
    code: z.string().trim().min(2).max(50).toUpperCase().optional(),
    type: z.enum(['percentage', 'fixed']).optional(),
    value: z.number().positive('Value must be positive').optional(),
    minimumOrderAmount: z.number().min(0).optional(),
    maximumDiscount: z.number().positive().optional().nullable(),
    expiresAt: futureIsoDate.optional(),
    usageLimit: z.number().int().positive().optional().nullable(),
    isFirstOrderOnly: z.boolean().optional(),
    isActive: z.boolean().optional(),
    applicableCategories: z.array(objectId('category ID')).optional(),
    applicableProducts: z.array(objectId('product ID')).optional(),
  }),
).refine((data) => !(data.type === 'percentage' && data.value !== undefined && data.value > 100), {
  message: 'Percentage value cannot exceed 100',
  path: ['value'],
});

const applyCouponSchema = z.object({
  code: z
    .string({ error: 'Coupon code is required' })
    .trim()
    .min(1, 'Coupon code cannot be empty')
    .toUpperCase(),
});

const couponIdSchema = z.object({
  id: objectId('coupon ID'),
});

module.exports = {
  createCouponSchema,
  updateCouponSchema,
  applyCouponSchema,
  couponIdSchema,
};
