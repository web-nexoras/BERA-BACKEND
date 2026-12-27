'use strict';

const { z } = require('zod');
const { CHAT_SESSION_STATUSES } = require('./chatSession.model');

const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid chat session ID');

const customerMessageSchema = z.object({
  visitorId: z.string().trim().min(4).max(120).optional(),
  message: z.string().trim().min(1, 'Please type a message').max(1500, 'Message is too long'),
  customerName: z.string().trim().max(120).optional().default(''),
  customerPhone: z.string().trim().max(30).optional().default(''),
});

const sessionIdParamSchema = z.object({
  sessionId: objectIdSchema,
});

const adminReplySchema = z.object({
  message: z.string().trim().min(1, 'Please enter a reply').max(2000),
});

const adminStatusSchema = z.object({
  status: z.enum(CHAT_SESSION_STATUSES),
});

module.exports = {
  customerMessageSchema,
  sessionIdParamSchema,
  adminReplySchema,
  adminStatusSchema,
};
