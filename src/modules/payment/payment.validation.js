'use strict';

const { z } = require('zod');
const { objectId, pageQuery, limitQuery } = require('../../utils/validation');
const { assertNoRawCardFields } = require('../../services/payments/paymentProvider.interface');

const rejectRawCardData = (data, ctx) => {
  const forbiddenField = assertNoRawCardFields(data);
  if (forbiddenField) {
    ctx.addIssue({
      code: 'custom',
      path: [forbiddenField],
      message: 'Raw card details must never be sent to our server; complete card entry only on the hosted gateway.',
    });
  }
};

const initPaymentSchema = z
  .object({
    orderId: objectId('orderId'),
    gateway: z.enum(['sslcommerz']).optional(),
    paymentChannel: z.enum(['mobile_banking', 'card']).optional(),
    providerCode: z.string().trim().max(40).optional(),
    paymentMethodLabel: z.string().trim().max(60).optional(),
    idempotencyKey: z.string().trim().min(8).max(120).optional(),
  })
  .passthrough()
  .superRefine(rejectRawCardData);

const sslcommerzSuccessSchema = z
  .object({
    val_id: z.string().optional(),
    tran_id: z.string().min(1, 'tran_id is required'),
    store_id: z.string().optional(),
    amount: z.union([z.string(), z.number()]).optional(),
    currency: z.string().optional(),
    status: z.string().optional(),
    bank_tran_id: z.string().optional(),
    tran_date: z.string().optional(),
    verify_sign: z.string().optional(),
    verify_key: z.string().optional(),
    verify_sign_sha2: z.string().optional(),
  })
  .passthrough(); // preserve extra SSLCommerz gateway fields

const paymentQuerySchema = z.object({
  page: pageQuery(),
  limit: limitQuery(10, 100),
  status: z.enum(['pending', 'completed', 'failed', 'cancelled', 'refunded']).optional(),
  method: z.enum(['sslcommerz', 'cod']).optional(),
});

const refundSchema = z.object({
  orderId: objectId('orderId'),
  amount: z.coerce.number().positive('Refund amount must be greater than zero').optional(),
});

module.exports = {
  initPaymentSchema,
  sslcommerzSuccessSchema,
  paymentQuerySchema,
  refundSchema,
};
