'use strict';

const { z } = require('zod');
const { objectId, bdPhoneField, requireAtLeastOneField } = require('../../utils/validation');

const addressFields = {
  label: z.enum(['home', 'work', 'other']),
  recipientName: z
    .string({ error: 'Recipient name is required' })
    .trim()
    .min(2, 'Recipient name must be at least 2 characters')
    .max(100, 'Recipient name cannot exceed 100 characters'),
  phone: bdPhoneField(),
  addressLine1: z
    .string({ error: 'Address line 1 is required' })
    .trim()
    .min(5, 'Address line 1 must be at least 5 characters')
    .max(200, 'Address line 1 cannot exceed 200 characters'),
  addressLine2: z
    .string()
    .trim()
    .max(200, 'Address line 2 cannot exceed 200 characters')
    .optional()
    .nullable(),
  city: z
    .string({ error: 'City is required' })
    .trim()
    .min(2, 'City must be at least 2 characters')
    .max(100, 'City cannot exceed 100 characters'),
  district: z
    .string({ error: 'District is required' })
    .trim()
    .min(2, 'District must be at least 2 characters')
    .max(100, 'District cannot exceed 100 characters'),
  division: z
    .string({ error: 'Division is required' })
    .trim()
    .min(2, 'Division must be at least 2 characters')
    .max(100, 'Division cannot exceed 100 characters'),
  postalCode: z
    .string({ error: 'Postal code is required' })
    .trim()
    .regex(/^\d{4}$/, 'Postal code must be a 4-digit number'),
  isDefault: z.boolean(),
};

const updateProfileSchema = requireAtLeastOneField(
  z.object({
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(100, 'Name cannot exceed 100 characters')
      .optional(),
    phone: bdPhoneField().or(z.literal('')).optional().nullable(),
    bio: z.string().trim().max(500, 'Bio cannot exceed 500 characters').optional(),
    avatar: z.string().url('Avatar must be a valid URL').optional().nullable(),
  }),
);

const addAddressSchema = z.object({
  ...addressFields,
  label: addressFields.label.default('home'),
  isDefault: addressFields.isDefault.default(false),
});

const updateAddressSchema = requireAtLeastOneField(
  z.object({
    label: addressFields.label.optional(),
    recipientName: addressFields.recipientName.optional(),
    phone: addressFields.phone.optional(),
    addressLine1: addressFields.addressLine1.optional(),
    addressLine2: addressFields.addressLine2,
    city: addressFields.city.optional(),
    district: addressFields.district.optional(),
    division: addressFields.division.optional(),
    postalCode: addressFields.postalCode.optional(),
    isDefault: addressFields.isDefault.optional(),
  }),
);

const addressIdParamSchema = z.object({
  addressId: objectId('addressId'),
});

module.exports = {
  objectIdSchema: objectId('ID'),
  updateProfileSchema,
  addAddressSchema,
  updateAddressSchema,
  addressIdParamSchema,
};
