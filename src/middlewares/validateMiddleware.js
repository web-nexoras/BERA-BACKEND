'use strict';

const { StatusCodes } = require('http-status-codes');
const { errorResponse } = require('../utils/apiResponse');

function formatZodErrors(zodError) {
  const issues = zodError.issues || zodError.errors || [];
  return issues.map((issue) => ({
    field: issue.path.join('.') || 'value',
    message: issue.message,
    code: issue.code,
  }));
}

/**
 * Validate and sanitize a request field.
 */
function createValidator(target, schema) {
  return function validationMiddleware(req, res, next) {
    const result = schema.safeParse(req[target]);

    if (!result.success) {
      return errorResponse(
        res,
        'Validation failed',
        StatusCodes.BAD_REQUEST,
        formatZodErrors(result.error),
      );
    }

    req[target] = result.data;
    return next();
  };
}

const validateBody = (schema) => createValidator('body', schema);
const validateParams = (schema) => createValidator('params', schema);
const validateQuery = (schema) => createValidator('query', schema);

module.exports = {
  validateBody,
  validateParams,
  validateQuery,
};
