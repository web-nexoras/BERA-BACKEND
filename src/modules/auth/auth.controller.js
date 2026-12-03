'use strict';

const { StatusCodes } = require('http-status-codes');
const asyncHandler = require('../../utils/asyncHandler');
const { successResponse, createdResponse, errorResponse } = require('../../utils/apiResponse');
const authService = require('./auth.service');

const register = asyncHandler(async (req, res) => {
  const user = await authService.register(req.body);
  return createdResponse(res, 'Account created. Please check your email for the 6-digit verification code.', { user });
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const { user, accessToken, refreshToken } = await authService.login(email, password);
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
};
