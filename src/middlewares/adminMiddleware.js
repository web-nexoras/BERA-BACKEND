'use strict';

const { StatusCodes } = require('http-status-codes');
const { errorResponse } = require('../utils/apiResponse');

function requireAuthenticatedAdmin(req, res) {
  if (!req.user) {
    errorResponse(res, 'Authentication required.', StatusCodes.UNAUTHORIZED);
    return false;
  }
  if (String(req.user.role || '').toLowerCase() !== 'admin') {
    errorResponse(res, 'Access denied. Admin privileges required.', StatusCodes.FORBIDDEN);
    return false;
  }
  return true;
}

function isStaffOrAdmin(req, res, next) {
  if (!requireAuthenticatedAdmin(req, res)) return;
  return next();
}

function isAdmin(req, res, next) {
  if (!requireAuthenticatedAdmin(req, res)) return;
  if (req.user.adminPermissions?.canAccessAdvancedAdmin === false) {
    return errorResponse(res, 'Access denied. Admin privileges required.', StatusCodes.FORBIDDEN);
  }
  return next();
}

function canManagePaymentSettings(req, res, next) {
  if (!requireAuthenticatedAdmin(req, res)) return;
  if (req.user.adminPermissions?.canManagePaymentSettings !== true) {
    return errorResponse(res, 'Access denied. Payment settings administrator privileges required.', StatusCodes.FORBIDDEN);
  }
  return next();
}

function canPermanentlyDeleteOrders(req, res, next) {
  if (!requireAuthenticatedAdmin(req, res)) return;
  if (req.user.adminPermissions?.canPermanentlyDeleteOrders !== true) {
    return errorResponse(res, 'Access denied. Permanent order deletion is restricted.', StatusCodes.FORBIDDEN);
  }
  return next();
}

module.exports = { isStaffOrAdmin, isAdmin, canManagePaymentSettings, canPermanentlyDeleteOrders };
