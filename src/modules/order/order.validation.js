'use strict';

const { z } = require('zod');
const { objectId, bdPhoneField, requiredEnum, pageQuery, limitQuery } = require('../../utils/validation');
const { assertNoRawCardFields } = require('../../services/payments/paymentProvider.interface');
const {
  ORDER_STATUS_LIST,
  PAYMENT_STATUS_LIST,
  PAYMENT_METHODS,
} = require('../../constants/orderStateMachine');

const ORDER_STATUSES = ORDER_STATUS_LIST;
const PAYMENT_STATUSES = PAYMENT_STATUS_LIST;

const shippingAddressSchema = z.object({
  recipientName: z
    .string({ error: 'Recipient name is required' })
    .trim()
    .min(2, 'Recipient name must be at least 2 characters')
    .max(100, 'Recipient name cannot exceed 100 characters'),
  phone: bdPhoneField(),
  email: z.string().email('Please provide a valid email').trim().toLowerCase().optional(),
  addressLine1: z
    .string({ error: 'Address line 1 is required' })
    .trim()
    .min(5, 'Address must be at least 5 characters')
    .max(200, 'Address cannot exceed 200 characters'),
  addressLine2: z.string().trim().max(200).optional().default(''),
  area: z.string().trim().max(100).optional().default(''),
  upazila: z.string().trim().max(100).optional().default(''),
  city: z
    .string({ error: 'City is required' })
    .trim()
    .min(2, 'City name must be at least 2 characters')
    .max(100),
  district: z
    .string({ error: 'District is required' })
    .trim()
    .min(2, 'District name must be at least 2 characters')
    .max(100),
  division: z
    .string({ error: 'Division is required' })
    .trim()
    .min(2, 'Division name must be at least 2 characters')
    .max(100),
  postalCode: z.string().trim().max(10).optional(),
});

const checkoutSchema = z
  .object({
    shippingAddress: shippingAddressSchema,
    paymentMethod: requiredEnum(
      PAYMENT_METHODS,
      'Payment method is required',
      'Unsupported payment method',
    ),
    paymentChannel: z.enum(['cod', 'mobile_banking', 'card']).optional(),
    providerCode: z.string().trim().max(40).optional(),
    paymentMethodLabel: z.string().trim().max(60).optional(),
    idempotencyKey: z.string().trim().min(8).max(120).optional(),
    couponCode: z.string().trim().toUpperCase().optional().nullable(),
    notes: z.string().trim().max(500, 'Notes cannot exceed 500 characters').optional(),
  })
  .passthrough()
  .superRefine((data, ctx) => {
    const forbiddenField = assertNoRawCardFields(data);
    if (forbiddenField) {
      ctx.addIssue({
        code: 'custom',
        path: [forbiddenField],
        message: 'Raw card details must never be sent to our server.',
      });
    }
    if (data.paymentMethod === 'sslcommerz' && !data.shippingAddress.email) {
      ctx.addIssue({
        code: 'custom',
        path: ['shippingAddress', 'email'],
        message: 'Email is required for guest SSLCommerz checkout',
      });
    }
  });

const updateOrderStatusSchema = z.object({
  status: requiredEnum(ORDER_STATUSES, 'Status is required', 'Invalid order status'),
  note: z.string().trim().max(500).optional(),
});

const cancelOrderSchema = z.object({
  reason: z
    .string({ error: 'Cancellation reason is required' })
    .trim()
    .min(5, 'Please provide a reason of at least 5 characters')
    .max(500, 'Reason cannot exceed 500 characters'),
});

const orderQuerySchema = z.object({
  page: pageQuery(),
  limit: limitQuery(10, 100),
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  search: z.string().trim().max(100).optional(),
  archived: z.enum(['only', 'include', 'exclude']).optional(),
});

const orderIdParamSchema = z.object({
  orderId: objectId('orderId'),
});

const codOtpSendSchema = z.object({
  phone: bdPhoneField(),
});

const codOtpVerifySchema = z.object({
  phone: bdPhoneField(),
  code: z.string({ error: 'OTP code is required' }).trim().regex(/^\d{6}$/, 'OTP must be 6 digits'),
});

const changePaymentMethodSchema = z.object({
  paymentMethod: requiredEnum(['cod', 'bkash', 'nagad', 'rocket'], 'Payment method is required', 'Unsupported payment method'),
});

const ownerDeleteOrderSchema = z.object({
  reason: z.string({ error: 'Deletion reason is required' }).trim().min(5, 'Reason must be at least 5 characters').max(500),
});

const trackOrderQuerySchema = z
  .object({
    orderNumber: z.string().regex(/^(?:BERA-\d{6}-\d{4,}|NF-\d{4}-(?:[A-F0-9]{6}|[A-F0-9]{12}))$/, 'Invalid order number'),
    phone: z.string().trim().min(1).max(30).optional(),
    email: z.string().trim().email().toLowerCase().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.phone && !data.email) {
      ctx.addIssue({
        code: 'custom',
        path: ['phone'],
        message: 'Phone or email is required for verification',
      });
    }
  });

module.exports = {
  checkoutSchema,
  updateOrderStatusSchema,
  cancelOrderSchema,
  orderQuerySchema,
  orderIdParamSchema,
  trackOrderQuerySchema,
  codOtpSendSchema,
  codOtpVerifySchema,
  changePaymentMethodSchema,
  ownerDeleteOrderSchema,
};
