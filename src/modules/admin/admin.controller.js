'use strict';

const multer = require('multer');
const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const adminService = require('./admin.service');
const settingsService = require('./settings.service');
const paymentSettingsService = require('./paymentSettings.service');
const AuditLog = require('../audit/auditLog.model');
const { getRequestAuditMeta } = require('../audit/auditLog.service');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');
const { getDhakaYear } = require('../../utils/dhakaTime');
const AppError = require('../../utils/AppError');

const uploadQrMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
}).single('qrImage');

const getDashboardStats = asyncHandler(async (req, res) => {
  const stats = await adminService.getDashboardStats();
  return successResponse(res, 'Dashboard stats', stats);
});

const getMonthlySales = asyncHandler(async (req, res) => {
  const year = req.query.year ?? getDhakaYear();
  const data = await adminService.getMonthlySalesData(year);
  return successResponse(res, 'Monthly sales data', data);
});

const getRecentOrders = asyncHandler(async (req, res) => {
  const orders = await adminService.getRecentOrders(req.query.limit || 10);
  return successResponse(res, 'Recent orders', orders);
});

const getBestSellers = asyncHandler(async (req, res) => {
  const products = await adminService.getBestSellingProducts(req.query.limit || 10);
  return successResponse(res, 'Best selling products', products);
});

const getSalesReport = asyncHandler(async (req, res) => {
  const report = await adminService.getSalesReport(req.query.startDate, req.query.endDate);
  return successResponse(res, 'Sales report', report);
});

const getInventoryReport = asyncHandler(async (req, res) => {
  const report = await adminService.getInventoryReport();
  return successResponse(res, 'Inventory report', report);
});

const getCustomers = asyncHandler(async (req, res) => {
  const { customers, pagination } = await adminService.getCustomers(req.query);
  return paginatedResponse(res, 'Customers retrieved', customers, pagination);
});

const getCustomerById = asyncHandler(async (req, res) => {
  const customer = await adminService.getCustomerById(req.params.id);
  return successResponse(res, 'Customer retrieved', customer);
});

const blockCustomer = asyncHandler(async (req, res) => {
  const customer = await adminService.blockCustomer(req.params.id, req.user.id);
  return successResponse(res, 'Customer blocked', customer);
});

const unblockCustomer = asyncHandler(async (req, res) => {
  const customer = await adminService.unblockCustomer(req.params.id);
  return successResponse(res, 'Customer unblocked', customer);
});

const getSettings = asyncHandler(async (req, res) => {
  const settings = await settingsService.getSettings();
  const formatted = await paymentSettingsService.formatSettingsForViewer(settings, req.user);
  return successResponse(res, 'Settings retrieved', formatted);
});

const updateSettings = asyncHandler(async (req, res) => {
  const settings = await settingsService.updateSettings(req.body);
  const formatted = await paymentSettingsService.formatSettingsForViewer(settings, req.user);
  return successResponse(res, 'Settings updated', formatted);
});

const requestPaymentMethodChange = [
  (req, res, next) => {
    uploadQrMiddleware(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError('QR image file must not exceed 2 MB.', StatusCodes.BAD_REQUEST));
        }
        return next(new AppError(err.message || 'Invalid QR upload.', StatusCodes.BAD_REQUEST));
      }
      return next();
    });
  },
  asyncHandler(async (req, res) => {
    const reqMeta = {
      ...getRequestAuditMeta(req),
      frontendOrigin: req.get('x-frontend-origin') || req.get('origin') || '',
    };
    const result = await paymentSettingsService.requestPaymentMethodChange({
      ownerId: req.user.id,
      method: req.params.method,
      payload: req.body || {},
      qrFileBuffer: req.file?.buffer || null,
      reqMeta,
    });
    return successResponse(
      res,
      'Confirmation email sent to Admin. The previous configuration remains active until confirmed.',
      result,
    );
  }),
];

const confirmPaymentMethodChange = asyncHandler(async (req, res) => {
  const token = req.body?.token || req.query?.token;
  const result = await paymentSettingsService.confirmPaymentMethodChange(
    token,
    req.user || null,
    getRequestAuditMeta(req),
  );
  return successResponse(res, 'Payment settings change confirmed and activated.', result);
});

const revokePaymentMethodChange = asyncHandler(async (req, res) => {
  const token = req.body?.token || req.query?.token;
  const result = await paymentSettingsService.revokePaymentMethodChange(token, getRequestAuditMeta(req));
  return successResponse(
    res,
    'Pending payment changes revoked and payment settings locked for security.',
    result,
  );
});

const getPaymentAuditLogs = asyncHandler(async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const logs = await AuditLog.find({
    targetType: { $in: ['PaymentSettings', 'PendingPaymentChange', 'Order', 'PaymentAttempt'] },
  })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('actor', 'name email role')
    .lean();
  return successResponse(res, 'Audit logs retrieved', logs);
});

module.exports = {
  getDashboardStats,
  getMonthlySales,
  getRecentOrders,
  getBestSellers,
  getSalesReport,
  getInventoryReport,
  getCustomers,
  getCustomerById,
  blockCustomer,
  unblockCustomer,
  getSettings,
  updateSettings,
  requestPaymentMethodChange,
  confirmPaymentMethodChange,
  revokePaymentMethodChange,
  getPaymentAuditLogs,
};
