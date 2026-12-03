'use strict';

const { z } = require('zod');
const {
  objectId,
  idOrSlug,
  booleanQuery,
  pageQuery,
  limitQuery,
  requireAtLeastOneField,
} = require('../../utils/validation');

const nonNegativePrice = z.coerce
  .number({ error: 'Must be a number' })
  .nonnegative('Value cannot be negative');

const createProductSchema = z.object({
  name: z
    .string({ error: 'Product name is required' })
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(200, 'Name must be at most 200 characters'),
  description: z
    .string({ error: 'Description is required' })
    .trim()
    .min(10, 'Description must be at least 10 characters'),
  shortDescription: z
    .string()
    .trim()
    .max(500, 'Short description must be at most 500 characters')
    .optional()
    .default(''),
  sku: z
    .string({ error: 'SKU is required' })
    .trim()
    .min(2, 'SKU must be at least 2 characters')
    .max(50, 'SKU must be at most 50 characters')
    .toUpperCase(),
  category: objectId('category ID'),
  brand: objectId('brand ID').optional().nullable(),
  tags: z.array(z.string().trim().min(1)).optional().default([]),
  isFeatured: z.boolean().optional().default(false),
  isNewArrival: z.boolean().optional().default(false),
  isBestSeller: z.boolean().optional().default(false),
  basePrice: nonNegativePrice,
  scheduledPublishAt: z
    .string()
    .datetime({ message: 'scheduledPublishAt must be a valid ISO 8601 date' })
    .optional()
    .nullable(),
  status: z.enum(['draft', 'active', 'inactive', 'out_of_stock']).optional().default('draft'),
});

const updateProductSchema = requireAtLeastOneField(
  createProductSchema.partial().extend({
    isActive: z.boolean().optional(),
  }),
);

const variantSchema = z.object({
  size: z.string().trim().optional().default(''),
  color: z.string().trim().optional().default(''),
  colorCode: z
    .string()
    .trim()
    .regex(/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/, 'Color code must be a valid hex color')
    .or(z.literal(''))
    .optional()
    .default(''),
  sku: z
    .string({ error: 'Variant SKU is required' })
    .trim()
    .min(2, 'SKU must be at least 2 characters')
    .toUpperCase(),
  price: nonNegativePrice,
  regularPrice: nonNegativePrice,
  costPrice: nonNegativePrice.optional().default(0),
  stock: z.coerce.number().int('Stock must be an integer').min(0, 'Stock cannot be negative'),
  lowStockThreshold: z.coerce.number().int().min(0).optional().default(5),
  weight: z.coerce.number().min(0).optional().default(0),
});

const addVariantsSchema = z.object({
  variants: z
    .array(variantSchema)
    .min(1, 'At least one variant is required')
    .max(50, 'Cannot add more than 50 variants at once'),
});

const updateVariantSchema = requireAtLeastOneField(
  variantSchema
    .omit({ sku: true, stock: true })
    .extend({
      sku: z.string().trim().min(2).toUpperCase().optional(),
      isActive: z.boolean().optional(),
    })
    .partial()
    .strict(),
);

const productQuerySchema = z.object({
  page: pageQuery(),
  limit: limitQuery(20, 100),
  category: idOrSlug('category').optional(),
  brand: idOrSlug('brand').optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  size: z.string().trim().optional(),
  color: z.string().trim().optional(),
  search: z.string().trim().max(200).optional(),
  sort: z
    .enum(['price_asc', 'price_desc', 'newest', 'oldest', 'rating', 'popular', 'name_asc', 'name_desc'])
    .optional()
    .default('newest'),
  isFeatured: booleanQuery().optional(),
  isNewArrival: booleanQuery().optional(),
  isBestSeller: booleanQuery().optional(),
  inStock: booleanQuery().optional(),
  status: z.enum(['draft', 'active', 'inactive', 'out_of_stock']).optional(),
});

const productIdSchema = z.object({
  id: objectId('product ID'),
});

const productIdOrSlugSchema = z.object({
  id: idOrSlug('product ID or slug'),
});

const productVariantParamsSchema = z.object({
  id: objectId('product ID'),
  variantId: objectId('variant ID'),
});

const productImageParamsSchema = z.object({
  id: objectId('product ID'),
  imageId: objectId('image ID'),
});

module.exports = {
  createProductSchema,
  updateProductSchema,
  variantSchema,
  addVariantsSchema,
  updateVariantSchema,
  productQuerySchema,
  productIdSchema,
  productIdOrSlugSchema,
  productVariantParamsSchema,
  productImageParamsSchema,
};
