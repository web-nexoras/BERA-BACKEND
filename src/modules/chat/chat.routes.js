'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const chatController = require('./chat.controller');
const { authenticate, optionalAuth, attachSession } = require('../../middlewares/authMiddleware');
const { isStaffOrAdmin } = require('../../middlewares/adminMiddleware');
const { validateBody, validateParams } = require('../../middlewares/validateMiddleware');
const {
  customerMessageSchema,
  sessionIdParamSchema,
  adminReplySchema,
  adminStatusSchema,
} = require('./chat.validation');
const env = require('../../config/env');

const router = express.Router();

const chatMessageLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: { success: false, message: 'You are sending messages too quickly. Please wait a moment.' },
});

router.get('/session', optionalAuth, attachSession, chatController.getSession);
router.post(
  '/message',
  chatMessageLimiter,
  optionalAuth,
  attachSession,
  validateBody(customerMessageSchema),
  chatController.postMessage,
);

router.get('/admin/sessions', authenticate, isStaffOrAdmin, chatController.listAdminSessions);
router.get(
  '/admin/sessions/:sessionId',
  authenticate,
  isStaffOrAdmin,
  validateParams(sessionIdParamSchema),
  chatController.getAdminSession,
);
router.post(
  '/admin/sessions/:sessionId/reply',
  authenticate,
  isStaffOrAdmin,
  validateParams(sessionIdParamSchema),
  validateBody(adminReplySchema),
  chatController.replyAsAdmin,
);
router.patch(
  '/admin/sessions/:sessionId/status',
  authenticate,
  isStaffOrAdmin,
  validateParams(sessionIdParamSchema),
  validateBody(adminStatusSchema),
  chatController.updateAdminStatus,
);

module.exports = router;
