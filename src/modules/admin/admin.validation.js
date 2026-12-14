'use strict';

const { z } = require('zod');
const { objectId, booleanQuery, pageQuery, limitQuery, requireAtLeastOneField } = require('../../utils/validation');

const monthlySalesQuerySchema = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100).optional(),
  })
  .strict();

const limitOnlyQuerySchema = z.object({
  limit: limitQuery(10, 100),
});

const salesReportQuerySchema = z.object({
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
});

const customerQuerySchema = z.object({
  page: pageQuery(),
  limit: limitQuery(20, 100),
  search: z.string().trim().max(100).optional(),
  isBlocked: booleanQuery().optional(),
});

const customerIdParamSchema = z.object({
  id: objectId('customer ID'),
});

const updateSettingsSchema = requireAtLeastOneField(
  z
    .object({
      storeName: z.string().trim().min(1).max(200).optional(),
      storeLogo: z.string().trim().max(2048).optional(),
      storeEmail: z.string().trim().email().toLowerCase().optional(),
      storePhone: z.string().trim().max(30).optional(),
      storeAddress: z.string().trim().max(500).optional(),
      currency: z.string().trim().length(3).toUpperCase().optional(),
      deliveryChargeInsideDhaka: z.coerce.number().nonnegative().optional(),
      deliveryChargeOutsideDhaka: z.coerce.number().nonnegative().optional(),
      insideDhakaDistricts: z.array(z.string().trim().min(1).max(80)).max(64).optional(),
      insideDhakaAreas: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
      sslcommerzEnabled: z.boolean().optional(),
      codEnabled: z.boolean().optional(),
      manualPaymentWindowHours: z.coerce.number().int().min(1).max(168).optional(),
      maxManualPaymentAttempts: z.coerce.number().int().min(1).max(20).optional(),
      codRequireFirstOrderOtp: z.boolean().optional(),
      codMaxPerPhonePerDay: z.coerce.number().int().min(1).max(50).optional(),
      codMaxPerIpPerDay: z.coerce.number().int().min(1).max(100).optional(),
      codAbuseCancellationThreshold: z.coerce.number().int().min(1).max(20).optional(),
      codRequireAdvanceShipping: z.boolean().optional(),
      mobileBankingProviders: z
        .array(
          z.object({
            id: z.string().trim().min(1).max(30),
            name: z.string().trim().min(1).max(50),
            gatewayCode: z.string().trim().min(1).max(40),
            tagline: z.string().trim().max(80).optional(),
            enabled: z.boolean(),
          }),
        )
        .max(12)
        .optional(),
      newOrderSoundEnabled: z.boolean().optional(),
      maintenanceMode: z.boolean().optional(),
    })
    .strict(),
  'At least one setting must be provided',
);

const paymentMethodParamSchema = z.object({
  method: z.enum(['bkash', 'nagad', 'rocket']),
});

module.exports = {
  monthlySalesQuerySchema,
  limitOnlyQuerySchema,
  salesReportQuerySchema,
  customerQuerySchema,
  customerIdParamSchema,
  updateSettingsSchema,
  paymentMethodParamSchema,
};
