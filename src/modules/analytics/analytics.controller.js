'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const { successResponse } = require('../../utils/apiResponse');
const analyticsService = require('./analytics.service');

const recordEvent = asyncHandler(async (req, res) => {
  const visitorId = req.body.visitorId || req.headers['x-visitor-id'] || req.sessionId || req.user?._id?.toString() || '';
  const result = await analyticsService.trackEvent(
    {
      ...req.body,
      visitorId,
      referrer: req.body.referrer || req.headers.referer || '',
    },
    {
      userId: req.user?._id || null,
      userRole: req.user?.role || '',
      userAgent: req.headers['user-agent'] || '',
      sessionId: req.sessionId || '',
    },
  );
  return successResponse(res, 'Analytics event processed', result, StatusCodes.ACCEPTED);
});

const getAdminOverview = asyncHandler(async (req, res) => {
  const data = await analyticsService.getAdminAnalyticsOverview(req.query);
  return successResponse(res, 'Analytics overview retrieved', data);
});

const getAdminProductStats = asyncHandler(async (req, res) => {
  const data = await analyticsService.getProductAnalytics(req.params.productId);
  return successResponse(res, 'Product analytics retrieved', data);
});

const getAdminVisitors = asyncHandler(async (req, res) => {
  const data = await analyticsService.getAdminVisitors(req.query);
  return successResponse(res, 'Visitor activity retrieved', data);
});

const getAdminTopProducts = asyncHandler(async (req, res) => {
  const data = await analyticsService.getAdminTopProducts(req.query);
  return successResponse(res, 'Popular products retrieved', data);
});

module.exports = {
  recordEvent,
  getAdminOverview,
  getAdminProductStats,
  getAdminVisitors,
  getAdminTopProducts,
};
