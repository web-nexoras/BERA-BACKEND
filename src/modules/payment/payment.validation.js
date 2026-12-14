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

const submitManualPaymentSchema = z.object({
  orderId: objectId('orderId'),
  provider: z.enum(['bkash', 'nagad', 'rocket']),
  trxId: z.string({ error: 'Transaction ID is required' }).trim().min(8).max(20),
  senderNumber: z.string({ error: 'Sender mobile number is required' }).trim().min(10).max(20),
});

const correctTrxIdSchema = z.object({
  trxId: z.string({ error: 'New Transaction ID is required' }).trim().min(8).max(20),
});

const adminVerifyManualSchema = z
  .object({
    action: z.enum(['verify', 'reject']),
    receivedAmount: z.coerce.number().positive().optional(),
    rejectionReason: z.string().trim().min(4).max(400).optional(),
    adminNote: z.string().trim().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'verify' && (data.receivedAmount === undefined || !Number.isFinite(data.receivedAmount) || data.receivedAmount <= 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['receivedAmount'],
        message: 'Enter the actual received amount (> 0 BDT) from your wallet app.',
      });
    }
    if (data.action === 'reject' && (!data.rejectionReason || data.rejectionReason.trim().length < 4)) {
      ctx.addIssue({
        code: 'custom',
        path: ['rejectionReason'],
        message: 'A rejection reason (at least 4 characters) is required.',
      });
    }
  });

module.exports = {
  initPaymentSchema,
  sslcommerzSuccessSchema,
  paymentQuerySchema,
  refundSchema,
  submitManualPaymentSchema,
  correctTrxIdSchema,
  adminVerifyManualSchema,
};
