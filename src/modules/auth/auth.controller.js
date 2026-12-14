'use strict';

const { StatusCodes } = require('http-status-codes');
const env = require('../../config/env');
const asyncHandler = require('../../utils/asyncHandler');
const { successResponse, createdResponse, errorResponse } = require('../../utils/apiResponse');
const authService = require('./auth.service');
const analyticsService = require('../analytics/analytics.service');

const register = asyncHandler(async (req, res) => {
  const user = await authService.register(req.body);
  return createdResponse(res, 'Account created. Please check your email for the 6-digit verification code.', { user });
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const { user, accessToken, refreshToken } = await authService.login(email, password);
  const visitorId = req.headers['x-visitor-id'] || req.body.visitorId || '';
  if (visitorId && user?._id) {
    await analyticsService.linkVisitorToUser(visitorId, user._id, user.role).catch(() => {});
  }
  return successResponse(res, 'Logged in successfully.', { user, accessToken, refreshToken });
});

const verifyEmail = asyncHandler(async (req, res) => {
  const user = await authService.verifyEmail(req.params.token);
  return successResponse(res, 'Email verified successfully.', { user });
});

const verifyEmailOtp = asyncHandler(async (req, res) => {
  const user = await authService.verifyEmailOtp(req.body.email, req.body.otp);
  return successResponse(res, 'Email verified successfully.', { user });
});

const resendVerificationEmail = asyncHandler(async (req, res) => {
  await authService.resendVerificationEmail(req.body.email);
  return successResponse(res, 'If that email exists and is not verified, a verification code has been sent.');
});

const forgotPassword = asyncHandler(async (req, res) => {
  await authService.forgotPassword(req.body.email);
  return successResponse(res, 'If that email exists, a reset link has been sent.');
});

const resetPassword = asyncHandler(async (req, res) => {
  await authService.resetPassword(req.params.token, req.body.password);
  return successResponse(res, 'Password reset successfully. You can now log in.');
});

const refreshToken = asyncHandler(async (req, res) => {
  const rawToken = req.body.refreshToken || req.cookies?.refreshToken;
  if (!rawToken) {
    return errorResponse(res, 'Refresh token is required.', StatusCodes.BAD_REQUEST);
  }
  const tokens = await authService.refreshAccessToken(rawToken);
  return successResponse(res, 'Token refreshed.', tokens);
});

const logout = asyncHandler(async (req, res) => {
  const rawToken = req.body.refreshToken || req.cookies?.refreshToken;
  await authService.logout(req.user._id.toString(), rawToken);
  return successResponse(res, 'Logged out successfully.');
});

const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  await authService.changePassword(req.user._id.toString(), currentPassword, newPassword);
  return successResponse(res, 'Password changed. Please log in again.');
});

const getOAuthProviders = asyncHandler(async (_req, res) => {
  const providers = authService.getOAuthStatus();
  return successResponse(res, 'OAuth providers retrieved.', providers);
});

const googleLogin = asyncHandler(async (req, res) => {
  const nextPath = typeof req.query.next === 'string' ? req.query.next : '/account';
  const requestedOrigin = typeof req.query.origin === 'string' ? req.query.origin : undefined;
  const result = authService.getGoogleAuthUrl(nextPath, requestedOrigin);
  if (!result.configured || !result.url) {
    return res.redirect(`${result.frontendOrigin}/sign-in?oauth_error=google_not_configured`);
  }
  return res.redirect(result.url);
});

const googleCallback = asyncHandler(async (req, res) => {
  const fallbackOrigin = authService.resolveFallbackOriginFromState(req.query.state);
  if (req.query.error || !req.query.code) {
    const reason = encodeURIComponent(String(req.query.error || 'access_denied'));
    return res.redirect(`${fallbackOrigin}/sign-in?oauth_error=${reason}`);
  }
  try {
    const { exchangeCode, nextPath, frontendOrigin } = await authService.handleGoogleCallback({
      code: req.query.code,
      state: req.query.state,
    });
    const callbackUrl = new URL(`${frontendOrigin}/api/auth/google/callback`);
    callbackUrl.searchParams.set('code', exchangeCode);
    callbackUrl.searchParams.set('next', nextPath);
    return res.redirect(callbackUrl.toString());
  } catch (err) {
    const reason = encodeURIComponent(err.message || 'oauth_failed');
    return res.redirect(`${fallbackOrigin}/sign-in?oauth_error=${reason}`);
  }
});

const exchangeOAuthCode = asyncHandler(async (req, res) => {
  const result = await authService.exchangeOAuthCode(req.body.code);
  return successResponse(res, 'Logged in with Google successfully.', result);
});

const getTotpStatus = asyncHandler(async (req, res) => {
  const result = await authService.getTotpStatus(req.user.id);
  return successResponse(res, '2-step verification status retrieved.', result);
});

const setupTotp = asyncHandler(async (req, res) => {
  const result = await authService.setupTotp(req.user.id);
  return successResponse(res, '2-step verification setup generated.', result);
});

const enableTotp = asyncHandler(async (req, res) => {
  const { getRequestAuditMeta } = require('../audit/auditLog.service');
  const result = await authService.enableTotp(req.user.id, req.body, getRequestAuditMeta(req));
  return successResponse(res, '2-step verification enabled.', result);
});

const disableTotp = asyncHandler(async (req, res) => {
  const { getRequestAuditMeta } = require('../audit/auditLog.service');
  const result = await authService.disableTotp(req.user.id, req.body, getRequestAuditMeta(req));
  return successResponse(res, '2-step verification disabled.', result);
});

module.exports = {
  register,
  login,
  verifyEmail,
  verifyEmailOtp,
  resendVerificationEmail,
  forgotPassword,
  resetPassword,
  refreshToken,
  logout,
  changePassword,
  getOAuthProviders,
  googleLogin,
  googleCallback,
  exchangeOAuthCode,
  getTotpStatus,
  setupTotp,
  enableTotp,
  disableTotp,
};
