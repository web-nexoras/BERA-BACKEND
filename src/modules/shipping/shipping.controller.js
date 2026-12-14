'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const shippingService = require('./shipping.service');
const { successResponse } = require('../../utils/apiResponse');

const getShippingZones = asyncHandler(async (req, res) => {
  const zones = await shippingService.getShippingZones();
  return successResponse(res, 'Shipping zones retrieved', zones);
});

const getShippingCharge = asyncHandler(async (req, res) => {
  const result = await shippingService.getShippingCharge(req.query.district, req.query.area);
  return successResponse(res, 'Shipping charge retrieved', result);
});

const createZone = asyncHandler(async (req, res) => {
  const zone = await shippingService.createZone(req.body);
  return successResponse(res, 'Shipping zone created', zone, StatusCodes.CREATED);
});

const updateZone = asyncHandler(async (req, res) => {
  const zone = await shippingService.updateZone(req.params.id, req.body);
  return successResponse(res, 'Shipping zone updated', zone);
});

const deleteZone = asyncHandler(async (req, res) => {
  await shippingService.deleteZone(req.params.id);
  return successResponse(res, 'Shipping zone deleted');
});

module.exports = {
  getShippingZones,
  getShippingCharge,
  createZone,
  updateZone,
  deleteZone,
};
