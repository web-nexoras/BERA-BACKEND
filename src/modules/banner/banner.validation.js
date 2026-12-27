'use strict';

const { z } = require('zod');
const { BANNER_PLACEMENTS } = require('./banner.model');

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const safeHrefSchema = z
  .string()
  .trim()
  .max(240)
  .refine(
    (val) => !val || val.startsWith('/') || val.startsWith('https://') || val.startsWith('http://'),
    'Link must start with /, https://, or http://',
  );

const boolLike = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    return val === 'true' || val === '1' || val === 'on';
  });

const numberLike = z
  .union([z.number(), z.string()])
  .transform((val) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  });

const createBannerSchema = z.object({
  placement: z.enum(BANNER_PLACEMENTS).optional().default('hero'),
  eyebrow: z.string().trim().max(80).optional().default(''),
  title: z.string().trim().min(2, 'Banner headline is required').max(140),
  highlight: z.string().trim().max(60).optional().default(''),
  subtitle: z.string().trim().max(320).optional().default(''),
  ctaLabel: z.string().trim().max(40).optional().default('Shop now'),
  ctaHref: safeHrefSchema.optional().default('/products'),
  sortOrder: numberLike.optional(),
  isActive: boolLike.optional().default(true),
});

const updateBannerSchema = z.object({
  placement: z.enum(BANNER_PLACEMENTS).optional(),
  eyebrow: z.string().trim().max(80).optional(),
  title: z.string().trim().min(2, 'Banner headline must be at least 2 characters').max(140).optional(),
  highlight: z.string().trim().max(60).optional(),
  subtitle: z.string().trim().max(320).optional(),
  ctaLabel: z.string().trim().max(40).optional(),
  ctaHref: safeHrefSchema.optional(),
  sortOrder: numberLike.optional(),
  isActive: boolLike.optional(),
});

const reorderBannersSchema = z.object({
  orderedIds: z
    .array(z.string().regex(objectIdRegex, 'Invalid banner ID'))
    .min(1, 'At least one banner ID is required')
    .max(50),
});

const bannerIdParamSchema = z.object({
  id: z.string().regex(objectIdRegex, 'Invalid banner ID'),
});

module.exports = {
  createBannerSchema,
  updateBannerSchema,
  reorderBannersSchema,
  bannerIdParamSchema,
};
