'use strict';

const jwt = require('jsonwebtoken');
const { StatusCodes } = require('http-status-codes');

const User = require('./auth.model');
const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');
const { hashToken } = require('../../utils/helpers');
const { assertDeliverableEmail } = require('../../utils/emailGuard');
const emailService = require('../../services/email.service');

const MAX_ACTIVE_REFRESH_TOKENS = 5;

function signAccessToken(user) {
  return jwt.sign(
    { id: user._id.toString(), role: user.role, email: user.email },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN },
  );
}

function signRefreshToken(user) {
  return jwt.sign(
    { id: user._id.toString() },
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.JWT_REFRESH_EXPIRES_IN },
  );
}

function generateTokenPair(user) {
  return {
    accessToken: signAccessToken(user),
    refreshToken: signRefreshToken(user),
  };
}

async function register({ name, email, password, phone }) {
  await assertDeliverableEmail(email);

  const existingUser = await User.findByEmail(email);
  if (existingUser) {
    const message = existingUser.isEmailVerified
      ? 'Email already registered.'
      : 'Email already registered. Please verify your email or request a new verification code.';
    throw new AppError(message, StatusCodes.CONFLICT);
  }

  const user = await User.create({ name, email, password, phone });
  const otp = user.createEmailVerificationOtp();
  await user.save({ validateBeforeSave: false });

  try {
    await emailService.sendVerificationOtpEmail(user, otp);
  } catch (error) {
    // Roll back the new account if we could not deliver the initial OTP email
    // so the user can retry registration cleanly after fixing email delivery.
    await User.deleteOne({ _id: user._id }).catch(() => {});
    logger.error('Verification OTP email failed during signup', {
      email: user.email,
      error: error.message,
    });
    throw new AppError(
      'Could not send verification code to your email. Please try again shortly.',
      StatusCodes.BAD_GATEWAY,
    );
  }

  return user.toJSON();
}

async function login(email, password) {
  const user = await User.findByEmail(email).select('+password +refreshTokens');
  if (!user) {
    throw new AppError('Invalid email or password.', StatusCodes.UNAUTHORIZED);
  }

  const isPasswordValid = await user.comparePassword(password);
  if (!isPasswordValid) {
    throw new AppError('Invalid email or password.', StatusCodes.UNAUTHORIZED);
  }

  if (user.isBlocked) {
    throw new AppError('Account suspended. Contact support.', StatusCodes.FORBIDDEN);
  }

  if (!user.isEmailVerified) {
    throw new AppError(
      'Please verify your email with the 6-digit code sent to your inbox before signing in.',
      StatusCodes.FORBIDDEN,
    );
  }

  const { accessToken, refreshToken } = generateTokenPair(user);
  user.refreshTokens = [hashToken(refreshToken), ...(user.refreshTokens || [])].slice(0, MAX_ACTIVE_REFRESH_TOKENS);
  user.lastLogin = new Date();
  await user.save({ validateBeforeSave: false });

  return {
    user: user.toJSON(),
    accessToken,
    refreshToken,
  };
}

async function verifyEmail(rawToken) {
  const hashedToken = hashToken(rawToken);
  const user = await User.findOne({
    emailVerificationToken: hashedToken,
    emailVerificationTokenExpires: { $gt: Date.now() },
  }).select('+emailVerificationToken +emailVerificationTokenExpires');

  if (!user) {
    throw new AppError('Verification token is invalid or expired.', StatusCodes.BAD_REQUEST);
  }

  user.isEmailVerified = true;
  user.emailVerificationToken = undefined;
  user.emailVerificationTokenExpires = undefined;
  await user.save({ validateBeforeSave: false });

  try {
    await emailService.sendWelcomeEmail(user);
  } catch (error) {
    logger.error('Welcome email failed', { email: user.email, error: error.message });
  }

  return user.toJSON();
}

async function verifyEmailOtp(email, otp) {
  const normalizedEmail = String(email).toLowerCase().trim();
  const hashedOtp = hashToken(String(otp).trim());

  const user = await User.findOne({
    email: normalizedEmail,
    emailVerificationToken: hashedOtp,
    emailVerificationTokenExpires: { $gt: Date.now() },
  }).select('+emailVerificationToken +emailVerificationTokenExpires');

  if (!user) {
    throw new AppError('Verification code is invalid or expired.', StatusCodes.BAD_REQUEST);
  }

  user.isEmailVerified = true;
  user.emailVerificationToken = undefined;
  user.emailVerificationTokenExpires = undefined;
  await user.save({ validateBeforeSave: false });

  try {
    await emailService.sendWelcomeEmail(user);
  } catch (error) {
    logger.error('Welcome email failed', { email: user.email, error: error.message });
  }

  return user.toJSON();
}

async function resendVerificationEmail(email) {
  const user = await User.findByEmail(email);
  if (!user || user.isEmailVerified) return;

  const otp = user.createEmailVerificationOtp();
  await user.save({ validateBeforeSave: false });

  try {
    await emailService.sendVerificationOtpEmail(user, otp);
  } catch (error) {
    logger.error('Verification OTP resend failed', { email: user.email, error: error.message });
    throw new AppError(
      'Verification code could not be sent. Please try again later.',
      StatusCodes.BAD_GATEWAY,
    );
  }
}

// Return silently if the email does not exist so attackers cannot enumerate accounts.
async function forgotPassword(email) {
  const user = await User.findByEmail(email);
  if (!user) return;

  const rawToken = user.createPasswordResetToken();
  await user.save({ validateBeforeSave: false });

  try {
    const resetUrl = `${env.FRONTEND_URL}/reset-password/${rawToken}`;
    await emailService.sendPasswordResetEmail(user, resetUrl);
  } catch (error) {
    user.passwordResetToken = undefined;
    user.passwordResetTokenExpires = undefined;
    await user.save({ validateBeforeSave: false });
    logger.error('Password reset email failed', { email: user.email, error: error.message });
    throw new AppError('Failed to send reset email. Try again.', StatusCodes.INTERNAL_SERVER_ERROR);
  }
}

async function resetPassword(rawToken, password) {
  const hashedToken = hashToken(rawToken);
  const user = await User.findOne({
    passwordResetToken: hashedToken,
    passwordResetTokenExpires: { $gt: Date.now() },
  }).select('+passwordResetToken +passwordResetTokenExpires +refreshTokens');

  if (!user) {
    throw new AppError('Reset token is invalid or expired.', StatusCodes.BAD_REQUEST);
  }

  user.password = password;
  user.passwordResetToken = undefined;
  user.passwordResetTokenExpires = undefined;
  user.refreshTokens = [];
  await user.save();

  return user.toJSON();
}

// Rotate refresh tokens on each use.
async function refreshAccessToken(refreshToken) {
  let decoded;
  try {
    decoded = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET);
  } catch {
    throw new AppError('Invalid or expired refresh token.', StatusCodes.UNAUTHORIZED);
  }

  const hashedToken = hashToken(refreshToken);
  const user = await User.findById(decoded.id).select('+refreshTokens');

  if (!user || !user.refreshTokens.includes(hashedToken)) {
    throw new AppError('Refresh token revoked. Please log in again.', StatusCodes.UNAUTHORIZED);
  }

  if (user.isBlocked) {
    throw new AppError('Account suspended.', StatusCodes.FORBIDDEN);
  }

  const tokens = generateTokenPair(user);
  const newHashedToken = hashToken(tokens.refreshToken);
  const remainingTokens = user.refreshTokens.filter((token) => token !== hashedToken);
  user.refreshTokens = [newHashedToken, ...remainingTokens].slice(0, MAX_ACTIVE_REFRESH_TOKENS);
  await user.save({ validateBeforeSave: false });

  return tokens;
}

async function logout(userId, refreshToken) {
  if (!refreshToken) return;
  const hashedToken = hashToken(refreshToken);
  await User.findByIdAndUpdate(userId, { $pull: { refreshTokens: hashedToken } });
}

async function changePassword(userId, currentPassword, newPassword) {
  const user = await User.findById(userId).select('+password +refreshTokens');
  if (!user) {
    throw new AppError('User not found.', StatusCodes.NOT_FOUND);
  }

  const isCurrentValid = await user.comparePassword(currentPassword);
  if (!isCurrentValid) {
    throw new AppError('Current password is incorrect.', StatusCodes.UNAUTHORIZED);
  }

  user.password = newPassword;
  user.refreshTokens = [];
  await user.save();

  return user.toJSON();
}

module.exports = {
  register,
  login,
  verifyEmail,
  verifyEmailOtp,
  resendVerificationEmail,
  forgotPassword,
  resetPassword,
  refreshAccessToken,
  logout,
  changePassword,
};
