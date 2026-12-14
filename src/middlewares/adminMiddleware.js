'use strict';

const { StatusCodes } = require('http-status-codes');
const { errorResponse } = require('../utils/apiResponse');

const STAFF_ROLES = ['staff', 'admin', 'owner'];
const ADMIN_ROLES = ['admin', 'owner'];
const OWNER_ROLES = ['owner'];

function hasRole(user, allowedRoles) {
  return Boolean(user && allowedRoles.includes(String(user.role || '').toLowerCase()));
}

function isStaffOrAdmin(req, res, next) {
  if (!req.user) return errorResponse(res, 'Authentication required.', StatusCodes.UNAUTHORIZED);
  if (!hasRole(req.user, STAFF_ROLES)) {
    return errorResponse(res, 'Access denied. Staff or Admin privileges required.', StatusCodes.FORBIDDEN);
  }
  return next();
}

function isAdmin(req, res, next) {
  if (!req.user) return errorResponse(res, 'Authentication required.', StatusCodes.UNAUTHORIZED);
  if (!hasRole(req.user, ADMIN_ROLES)) {
    return errorResponse(res, 'Access denied. Admin privileges required.', StatusCodes.FORBIDDEN);
  }
  return next();
}

function isOwner(req, res, next) {
  if (!req.user) return errorResponse(res, 'Authentication required.', StatusCodes.UNAUTHORIZED);
  if (!hasRole(req.user, OWNER_ROLES)) {
    return errorResponse(res, 'Access denied. Owner privileges required.', StatusCodes.FORBIDDEN);
  }
  return next();
}

module.exports = {
  isStaffOrAdmin,
  isAdmin,
  isOwner,
  hasRole,
  STAFF_ROLES,
  ADMIN_ROLES,
  OWNER_ROLES,
};
