'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const { successResponse } = require('../../utils/apiResponse');
const chatService = require('./chat.service');

const getSession = asyncHandler(async (req, res) => {
  const visitorId = req.query.visitorId || req.headers['x-visitor-id'] || req.sessionId || '';
  const data = await chatService.getOrCreateCustomerSession({
    visitorId,
    user: req.user || null,
  });
  return successResponse(res, 'Chat session retrieved', data);
});

const postMessage = asyncHandler(async (req, res) => {
  const visitorId = req.body.visitorId || req.headers['x-visitor-id'] || req.sessionId || '';
  const data = await chatService.sendCustomerMessage({
    visitorId,
    user: req.user || null,
    message: req.body.message,
    customerName: req.body.customerName,
    customerPhone: req.body.customerPhone,
  });
  return successResponse(res, 'Message sent', data, StatusCodes.CREATED);
});

const listAdminSessions = asyncHandler(async (req, res) => {
  const data = await chatService.listAdminChatSessions(req.query);
  return successResponse(res, 'Chat sessions retrieved', data);
});

const getAdminSession = asyncHandler(async (req, res) => {
  const data = await chatService.getAdminChatSessionById(req.params.sessionId);
  return successResponse(res, 'Chat session loaded', data);
});

const replyAsAdmin = asyncHandler(async (req, res) => {
  const data = await chatService.sendAdminReply(req.params.sessionId, req.user, req.body.message);
  return successResponse(res, 'Reply sent', data, StatusCodes.CREATED);
});

const updateAdminStatus = asyncHandler(async (req, res) => {
  const session = await chatService.updateAdminChatStatus(req.params.sessionId, req.body.status, req.user.id);
  return successResponse(res, 'Chat status updated', session);
});

module.exports = {
  getSession,
  postMessage,
  listAdminSessions,
  getAdminSession,
  replyAsAdmin,
  updateAdminStatus,
};
