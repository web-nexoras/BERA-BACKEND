'use strict';

const { z } = require('zod');
const { objectId, idOrSlug, booleanQuery, requireAtLeastOneField } = require('../../utils/validation');

const brandQuerySchema = z.object({
  includeInactive: booleanQuery().optional().default(false),
});

const brandFields = {
  name: z
    .string({ error: 'Brand name is required' })
    .trim()
    .min(1, 'Name cannot be empty')
    .max(100, 'Name must be at most 100 characters'),
  description: z
    .string()
    .trim()
    .max(2000, 'Description must be at most 2000 characters'),
  logo: z.string().url('Logo must be a valid URL').or(z.literal('')),
  website: z.string().url('Website must be a valid URL').or(z.literal('')),
  isActive: z.boolean(),
};

const createBrandSchema = z.object({
  name: brandFields.name,
  description: brandFields.description.optional().default(''),
  logo: brandFields.logo.optional().default(''),
  website: brandFields.website.optional().default(''),
  isActive: brandFields.isActive.optional().default(true),
});

const updateBrandSchema = requireAtLeastOneField(
  z.object({
    name: brandFields.name.optional(),
    description: brandFields.description.optional(),
    logo: brandFields.logo.optional(),
    website: brandFields.website.optional(),
    isActive: brandFields.isActive.optional(),
  }),
);

const brandIdSchema = z.object({
  id: objectId('brand ID'),
});

const brandIdOrSlugSchema = z.object({
  id: idOrSlug('brand ID or slug'),
});

module.exports = {
  createBrandSchema,
  updateBrandSchema,
  brandIdSchema,
  brandIdOrSlugSchema,
  brandQuerySchema,
};
