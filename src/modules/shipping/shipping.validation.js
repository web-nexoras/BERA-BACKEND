'use strict';

const { z } = require('zod');
const { objectId, requiredNumber, requireAtLeastOneField } = require('../../utils/validation');

const createZoneSchema = z.object({
  name: z
    .string({ error: 'Zone name is required' })
    .trim()
    .min(2, 'Zone name must be at least 2 characters'),
  districts: z
    .array(z.string().trim().min(1, 'District name cannot be empty'))
    .min(1, 'At least one district is required'),
  charge: requiredNumber('Charge', { min: 0 }),
  estimatedDays: z
    .string({ error: 'Estimated days is required' })
    .trim()
    .min(1, 'Estimated days is required'),
  isActive: z.boolean().optional().default(true),
});

const updateZoneSchema = requireAtLeastOneField(
  z.object({
    name: z.string().trim().min(2, 'Zone name must be at least 2 characters').optional(),
    districts: z.array(z.string().trim().min(1)).min(1).optional(),
    charge: z.number().nonnegative('Charge cannot be negative').optional(),
    estimatedDays: z.string().trim().min(1).optional(),
    isActive: z.boolean().optional(),
  }),
);

const zoneIdParamSchema = z.object({
  id: objectId('zone ID'),
});

const getChargeSchema = z
  .object({
    district: z
      .string({ error: 'District is required' })
      .trim()
      .min(2, 'District must be at least 2 characters')
      .max(100, 'District cannot exceed 100 characters'),
    area: z.string().trim().max(100).optional(),
  })
  .strict();

module.exports = {
  createZoneSchema,
  updateZoneSchema,
  zoneIdParamSchema,
  getChargeSchema,
};
