'use strict';

const { z } = require('zod');
const { objectId, requiredEnum, requiredNumber } = require('../../utils/validation');

const returnItemInput = z.object({
  orderItemId: objectId('orderItemId'),
  reason: z
    .string({ error: 'Return reason is required' })
    .trim()
    .min(5, 'Reason must be at least 5 characters')
    .max(500, 'Reason cannot exceed 500 characters'),
  quantity: requiredNumber('Quantity', { int: true, positive: true }),
});

const createReturnSchema = z.object({
  orderId: objectId('orderId'),
  items: z
    .array(returnItemInput)
    .min(1, 'At least one item must be specified for a return')
    .superRefine((items, ctx) => {
      const seen = new Set();
      items.forEach((item, index) => {
        const key = item.orderItemId.toLowerCase();
        if (seen.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'orderItemId'],
            message: 'Each order item may only be listed once',
          });
        }
        seen.add(key);
      });
    }),
});

const updateReturnStatusSchema = z.object({
  status: requiredEnum(
    ['approved', 'rejected', 'completed'],
    'Status is required',
    'Status must be "approved", "rejected", or "completed"',
  ),
  adminNotes: z.string().trim().max(500).optional(),
  refundAmount: z.coerce.number().min(0, 'Refund amount cannot be negative').optional(),
  refundMethod: z.string().trim().max(100).optional(),
});

const returnIdParamSchema = z.object({
  returnId: objectId('returnId'),
});

module.exports = {
  createReturnSchema,
  updateReturnStatusSchema,
  returnIdParamSchema,
};
