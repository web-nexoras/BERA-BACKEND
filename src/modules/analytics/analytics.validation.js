'use strict';

const { z } = require('zod');
const { ANALYTICS_EVENT_TYPES, DEVICE_TYPES } = require('./analyticsEvent.model');

const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid identifier');

const trackEventSchema = z.object({
  eventType: z.enum(ANALYTICS_EVENT_TYPES),
  visitorId: z.string().trim().min(4).max(120).optional(),
  productId: objectIdSchema.optional().nullable(),
  variantId: objectIdSchema.optional().nullable(),
  orderId: objectIdSchema.optional().nullable(),
  quantity: z.coerce.number().int().min(1).max(99).optional().default(1),
  searchQuery: z.string().trim().max(160).optional().default(''),
  referrer: z.string().trim().max(512).optional().default(''),
  device: z.enum(DEVICE_TYPES).optional(),
  path: z.string().trim().max(256).optional().default(''),
});

const overviewQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).optional().default(30),
  abandonedAfterMinutes: z.coerce.number().int().min(0).max(10080).optional().default(30),
});

const visitorsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  days: z.coerce.number().int().min(1).max(90).optional().default(30),
});

const topProductsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
});

const productIdParamSchema = z.object({
  productId: objectIdSchema,
});

module.exports = {
  trackEventSchema,
  overviewQuerySchema,
  visitorsQuerySchema,
  topProductsQuerySchema,
  productIdParamSchema,
};
