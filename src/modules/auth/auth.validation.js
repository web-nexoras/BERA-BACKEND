'use strict';

const { z } = require('zod');
const { emailField, passwordField, bdPhoneField } = require('../../utils/validation');

const registerSchema = z.object({
  name: z
    .string({ error: 'Name is required' })
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(100, 'Name cannot exceed 100 characters'),
  email: emailField(),
  password: passwordField(),
  phone: bdPhoneField().optional(),
});

const loginSchema = z.object({
  email: emailField(),
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required'),
});

const forgotPasswordSchema = z.object({
  email: emailField(),
});

const resetPasswordParamsSchema = z.object({
  token: z.string({ error: 'Reset token is required' }).min(1, 'Reset token is required'),
});

const resetPasswordSchema = z
  .object({
    password: passwordField(),
    confirmPassword: z.string({ error: 'Please confirm your password' }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

const verifyEmailSchema = z.object({
  token: z
    .string({ error: 'Verification token is required' })
    .min(1, 'Verification token is required'),
});

const verifyEmailOtpSchema = z.object({
  email: emailField(),
  otp: z
    .string({ error: 'Verification code is required' })
    .trim()
    .regex(/^\d{6}$/, 'Verification code must be 6 digits'),
});

const resendVerificationSchema = z.object({
  email: emailField(),
});

const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ error: 'Current password is required' })
      .min(1, 'Current password is required'),
    newPassword: passwordField('New password'),
    confirmPassword: z.string({ error: 'Please confirm your new password' }),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must be different from current password',
    path: ['newPassword'],
  });

const optionalRefreshTokenBody = z
  .object({
    refreshToken: z.string().min(1, 'Refresh token cannot be empty').optional(),
  })
  .strict()
  .optional()
  .default({});

const oauthExchangeSchema = z.object({
  code: z.string({ error: 'Authorization code is required' }).trim().min(1, 'Authorization code is required'),
});

const enableTotpSchema = z.object({
  secret: z.string({ error: 'Setup secret is required' }).trim().min(16).max(128),
  code: z.string({ error: '6-digit verification code is required' }).trim().regex(/^\d{6}$/, 'Code must be 6 digits'),
  currentPassword: z.string({ error: 'Current password is required' }).min(1, 'Current password is required'),
});

const disableTotpSchema = z.object({
  code: z.string({ error: '6-digit verification code is required' }).trim().regex(/^\d{6}$/, 'Code must be 6 digits'),
  currentPassword: z.string({ error: 'Current password is required' }).min(1, 'Current password is required'),
});

module.exports = {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordParamsSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  verifyEmailOtpSchema,
  resendVerificationSchema,
  changePasswordSchema,
  refreshTokenSchema: optionalRefreshTokenBody,
  logoutSchema: optionalRefreshTokenBody,
  oauthExchangeSchema,
  enableTotpSchema,
  disableTotpSchema,
};
