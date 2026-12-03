'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const returnService = require('./return.service');
const { successResponse, paginatedResponse } = require('../../utils/apiResponse');

const createReturn = asyncHandler(async (req, res) => {
  const returnDoc = await returnService.createReturnRequest(req.user.id, req.body);
  return successResponse(res, 'Return request submitted', returnDoc, StatusCodes.CREATED);
});

const getMyReturns = asyncHandler(async (req, res) => {
  const { returns, pagination } = await returnService.getMyReturns(req.user.id, req.query);
  return paginatedResponse(res, 'Returns retrieved', returns, pagination);
});

const getAllReturns = asyncHandler(async (req, res) => {
  const { returns, pagination } = await returnService.getAllReturns(req.query);
  return paginatedResponse(res, 'Returns retrieved', returns, pagination);
});

const updateReturnStatus = asyncHandler(async (req, res) => {
  const returnDoc = await returnService.updateReturnStatus(req.params.returnId, req.body, req.user.id);
  return successResponse(res, 'Return status updated', returnDoc);
});

module.exports = {
  createReturn,
  getMyReturns,
  getAllReturns,
  updateReturnStatus,
};
