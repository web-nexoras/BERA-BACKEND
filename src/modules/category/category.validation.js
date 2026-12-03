'use strict';

const { z } = require('zod');
const { objectId, idOrSlug, booleanQuery, requireAtLeastOneField } = require('../../utils/validation');

const categoryQuerySchema = z.object({
  includeInactive: booleanQuery().optional().default(false),
  parent: z.union([z.literal('root'), objectId('parent category ID')]).optional(),
});

const categoryFields = {
  name: z
    .string({ error: 'Category name is required' })
    .trim()
    .min(1, 'Name cannot be empty')
    .max(100, 'Name must be at most 100 characters'),
  description: z
    .string()
    .trim()
    .max(1000, 'Description must be at most 1000 characters'),
  image: z.string().url('Image must be a valid URL').or(z.literal('')),
  parent: objectId('parent category ID').optional().nullable(),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0, 'Sort order cannot be negative'),
};

const createCategorySchema = z.object({
  name: categoryFields.name,
  description: categoryFields.description.optional().default(''),
  image: categoryFields.image.optional().default(''),
  parent: categoryFields.parent,
  isActive: categoryFields.isActive.optional().default(true),
  sortOrder: categoryFields.sortOrder.optional().default(0),
});

const updateCategorySchema = requireAtLeastOneField(
  z.object({
    name: categoryFields.name.optional(),
    description: categoryFields.description.optional(),
    image: categoryFields.image.optional(),
    parent: categoryFields.parent,
    isActive: categoryFields.isActive.optional(),
    sortOrder: categoryFields.sortOrder.optional(),
  }),
);

const categoryIdSchema = z.object({
  id: objectId('category ID'),
});

const categoryIdOrSlugSchema = z.object({
  id: idOrSlug('category ID or slug'),
});

module.exports = {
  createCategorySchema,
  updateCategorySchema,
  categoryIdSchema,
  categoryIdOrSlugSchema,
  categoryQuerySchema,
};
