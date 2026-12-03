'use strict';

const { z } = require('zod');
const { checkEmailPolicy } = require('./emailGuard');

/**
 * Shared Zod Validation Helpers
 * -----------------------------
 * Keeps all module validation files short, consistent, and easy to read.
 */

const OBJECT_ID_REGEX = /^[a-f\d]{24}$/i;
const SLUG_OR_ID_REGEX = /^(?:[a-f\d]{24}|[a-z0-9]+(?:-[a-z0-9]+)*)$/i;
const BD_PHONE_REGEX = /^(?:\+?880|0)1[3-9]\d{8}$/;

function objectId(label = 'ID') {
  return z
    .string({ error: `${label} is required` })
    .regex(OBJECT_ID_REGEX, `Invalid ${label} format`);
}

function idOrSlug(label = 'ID') {
  return z
    .string({ error: `${label} is required` })
    .trim()
    .regex(SLUG_OR_ID_REGEX, `Invalid ${label} format`);
}

function emailField() {
  return z
    .string({ error: 'Email is required' })
    .trim()
    .toLowerCase()
    .email('Please provide a valid email address')
    .superRefine((value, ctx) => {
      const policy = checkEmailPolicy(value);
      if (!policy.valid) {
        ctx.addIssue({ code: 'custom', message: policy.reason });
      }
    });
}

function passwordField(label = 'Password') {
  return z
    .string({ error: `${label} is required` })
    .min(8, `${label} must be at least 8 characters`)
    .max(128, `${label} cannot exceed 128 characters`)
    .regex(/[A-Z]/, `${label} must contain at least one uppercase letter`)
    .regex(/[a-z]/, `${label} must contain at least one lowercase letter`)
    .regex(/[0-9]/, `${label} must contain at least one number`)
    .regex(
      /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?`~]/,
      `${label} must contain at least one special character`,
    );
}

function bdPhoneField(message = 'Please provide a valid Bangladeshi phone number') {
  return z
    .string({ error: 'Phone number is required' })
    .trim()
    .regex(BD_PHONE_REGEX, message);
}

function requiredEnum(values, requiredMessage, invalidMessage) {
  return z.enum(values, {
    error: (issue) => (issue.input === undefined ? requiredMessage : invalidMessage),
  });
}

function requiredNumber(label, { int = false, positive = false, min, max } = {}) {
  let schema = z.number({
    error: (issue) => (issue.input === undefined ? `${label} is required` : `${label} must be a number`),
  });
  if (int) schema = schema.int(`${label} must be an integer`);
  if (positive) schema = schema.positive(`${label} must be greater than zero`);
  if (min !== undefined) schema = schema.min(min, `${label} must be at least ${min}`);
  if (max !== undefined) schema = schema.max(max, `${label} cannot exceed ${max}`);
  return schema;
}

function booleanQuery() {
  return z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true');
}

function pageQuery() {
  return z.coerce.number().int().positive().default(1);
}

function limitQuery(defaultLimit = 20, maxLimit = 100) {
  return z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit);
}

function requireAtLeastOneField(schema, message = 'At least one field must be provided for update') {
  return schema.refine((data) => Object.keys(data).length > 0, { message });
}

module.exports = {
  OBJECT_ID_REGEX,
  SLUG_OR_ID_REGEX,
  BD_PHONE_REGEX,
  objectId,
  idOrSlug,
  emailField,
  passwordField,
  bdPhoneField,
  requiredEnum,
  requiredNumber,
  booleanQuery,
  pageQuery,
  limitQuery,
  requireAtLeastOneField,
};
