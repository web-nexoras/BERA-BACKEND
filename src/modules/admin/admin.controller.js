'use strict';

const asyncHandler = require('../../utils/asyncHandler');
const adminService = require('./admin.service');
const settingsService = require('./settings.service');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');
const { getDhakaYear } = require('../../utils/dhakaTime');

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
  return successResponse(res, 'Settings retrieved', settings);
});

const updateSettings = asyncHandler(async (req, res) => {
  const settings = await settingsService.updateSettings(req.body);
  return successResponse(res, 'Settings updated', settings);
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
};
