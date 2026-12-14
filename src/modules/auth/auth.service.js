'use strict';

const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const axios = require('axios');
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

  if (user.authProvider === 'google' && !user.password) {
    throw new AppError('This account uses Google Sign-In. Please continue with Google.', StatusCodes.UNAUTHORIZED);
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
  if (!user.password) {
    throw new AppError(
      'This account uses Google sign-in and does not have a local password set.',
      StatusCodes.BAD_REQUEST,
    );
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

function getGoogleCallbackUrl() {
  return env.GOOGLE_CALLBACK_URL || `${env.APP_URL}/api/v1/auth/google/callback`;
}

function getOAuthStatus() {
  return {
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  };
}

function sanitizeNextPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.startsWith('/') || rawPath.startsWith('//')) {
    return '/account';
  }
  return rawPath;
}

function sanitizeFrontendOrigin(rawOrigin) {
  if (typeof rawOrigin === 'string') {
    const trimmed = rawOrigin.trim().replace(/\/$/, '');
    if (/^https?:\/\/[^/\s]+$/i.test(trimmed) && env.isAllowedOrigin(trimmed)) {
      return trimmed;
    }
  }
  return env.FRONTEND_URL.replace(/\/$/, '');
}

function resolveFallbackOriginFromState(rawState) {
  try {
    const decoded = jwt.verify(String(rawState || ''), env.JWT_ACCESS_SECRET);
    if (decoded?.purpose === 'google_oauth_state' && decoded.frontendOrigin) {
      return sanitizeFrontendOrigin(decoded.frontendOrigin);
    }
  } catch {
    // Ignore expired/invalid state and fall back to default frontend URL.
  }
  return env.FRONTEND_URL.replace(/\/$/, '');
}

function getGoogleAuthUrl(nextPath = '/account', frontendOrigin) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return { configured: false, url: null, frontendOrigin: sanitizeFrontendOrigin(frontendOrigin) };
  }

  const safeOrigin = sanitizeFrontendOrigin(frontendOrigin);
  const state = jwt.sign(
    {
      purpose: 'google_oauth_state',
      nextPath: sanitizeNextPath(nextPath),
      frontendOrigin: safeOrigin,
      nonce: crypto.randomBytes(12).toString('hex'),
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '10m' },
  );

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: getGoogleCallbackUrl(),
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'offline',
    prompt: 'select_account',
    state,
  });

  return {
    configured: true,
    url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    frontendOrigin: safeOrigin,
  };
}

async function handleGoogleCallback({ code, state }) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new AppError('Google OAuth is not configured on the server.', StatusCodes.SERVICE_UNAVAILABLE);
  }

  let decodedState;
  try {
    decodedState = jwt.verify(String(state || ''), env.JWT_ACCESS_SECRET);
  } catch {
    throw new AppError('Google sign-in session expired. Please try again.', StatusCodes.BAD_REQUEST);
  }
  if (decodedState?.purpose !== 'google_oauth_state') {
    throw new AppError('Invalid OAuth state.', StatusCodes.BAD_REQUEST);
  }

  const tokenResponse = await axios.post(
    'https://oauth2.googleapis.com/token',
    new URLSearchParams({
      code: String(code),
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: getGoogleCallbackUrl(),
      grant_type: 'authorization_code',
    }).toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10_000 },
  );

  const googleAccessToken = tokenResponse.data?.access_token;
  if (!googleAccessToken) {
    throw new AppError('Could not complete Google authentication.', StatusCodes.BAD_GATEWAY);
  }

  const profileResponse = await axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${googleAccessToken}` },
    timeout: 10_000,
  });

  const profile = profileResponse.data || {};
  if (!profile.email || !profile.email_verified) {
    throw new AppError('Your Google account email must be verified.', StatusCodes.FORBIDDEN);
  }

  const normalizedEmail = String(profile.email).toLowerCase().trim();
  let user = await User.findOne({ $or: [{ googleId: profile.sub }, { email: normalizedEmail }] });

  if (!user) {
    user = await User.create({
      name: profile.name || normalizedEmail.split('@')[0],
      email: normalizedEmail,
      authProvider: 'google',
      googleId: profile.sub,
      avatar: profile.picture || null,
      isEmailVerified: true,
    });
  } else {
    if (user.isBlocked) {
      throw new AppError('Account suspended. Contact support.', StatusCodes.FORBIDDEN);
    }
    if (!user.googleId) user.googleId = profile.sub;
    if (!user.avatar && profile.picture) user.avatar = profile.picture;
    user.isEmailVerified = true;
    await user.save({ validateBeforeSave: false });
  }

  const exchangeCode = jwt.sign(
    { purpose: 'oauth_exchange', uid: user._id.toString() },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '2m' },
  );

  return {
    exchangeCode,
    nextPath: sanitizeNextPath(decodedState.nextPath),
    frontendOrigin: sanitizeFrontendOrigin(decodedState.frontendOrigin),
  };
}

async function exchangeOAuthCode(code) {
  let payload;
  try {
    payload = jwt.verify(String(code), env.JWT_ACCESS_SECRET);
  } catch {
    throw new AppError('Invalid or expired OAuth code.', StatusCodes.UNAUTHORIZED);
  }

  if (payload?.purpose !== 'oauth_exchange' || !payload.uid) {
    throw new AppError('Invalid OAuth code.', StatusCodes.UNAUTHORIZED);
  }

  const user = await User.findById(payload.uid).select('+refreshTokens');
  if (!user) {
    throw new AppError('User account not found.', StatusCodes.UNAUTHORIZED);
  }
  if (user.isBlocked) {
    throw new AppError('Account suspended. Contact support.', StatusCodes.FORBIDDEN);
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

async function getTotpStatus(userId) {
  const user = await User.findById(userId).select('role adminPermissions totpEnabled totpVerifiedAt paymentSettingsLocked').lean();
  if (!user) throw new AppError('User not found.', StatusCodes.NOT_FOUND);
  return {
    totpEnabled: Boolean(user.totpEnabled),
    totpVerifiedAt: user.totpVerifiedAt || null,
    recommended: user.role === 'admin' && user.adminPermissions?.canManagePaymentSettings === true && !user.totpEnabled,
    paymentSettingsLocked: Boolean(user.paymentSettingsLocked),
  };
}

async function setupTotp(userId) {
  const user = await User.findById(userId).select('email role adminPermissions totpEnabled').lean();
  if (!user) throw new AppError('User not found.', StatusCodes.NOT_FOUND);
  if (user.role !== 'admin' || user.adminPermissions?.canAccessAdvancedAdmin === false) {
    throw new AppError('2-step verification setup here is restricted to Admin accounts.', StatusCodes.FORBIDDEN);
  }
  const { generateTotpSetup } = require('../../utils/totp');
  return generateTotpSetup({ email: user.email });
}

async function enableTotp(userId, { secret, code, currentPassword }, reqMeta = {}) {
  const user = await User.findById(userId).select('+password +totpSecretEncrypted');
  if (!user) throw new AppError('User not found.', StatusCodes.NOT_FOUND);
  if (!user.password) {
    throw new AppError('Set a local password before enabling 2-step verification.', StatusCodes.BAD_REQUEST);
  }
  const passwordValid = await user.comparePassword(String(currentPassword || ''));
  if (!passwordValid) {
    throw new AppError('Current password is incorrect.', StatusCodes.UNAUTHORIZED);
  }
  const { encryptTotpSecret, verifyTotpCode } = require('../../utils/totp');
  if (!verifyTotpCode(secret, code)) {
    throw new AppError('Invalid authenticator verification code.', StatusCodes.BAD_REQUEST);
  }
  user.totpSecretEncrypted = encryptTotpSecret(secret);
  user.totpEnabled = true;
  user.totpVerifiedAt = new Date();
  await user.save({ validateBeforeSave: false });

  const { recordAuditLog } = require('../audit/auditLog.service');
  await recordAuditLog({
    actor: user,
    actorRole: user.role,
    actorEmail: user.email,
    action: 'security.totp_enabled',
    targetType: 'User',
    targetId: user._id,
    ip: reqMeta.ip || '',
    userAgent: reqMeta.userAgent || '',
  });
  return { totpEnabled: true, totpVerifiedAt: user.totpVerifiedAt };
}

async function disableTotp(userId, { code, currentPassword }, reqMeta = {}) {
  const user = await User.findById(userId).select('+password +totpSecretEncrypted');
  if (!user) throw new AppError('User not found.', StatusCodes.NOT_FOUND);
  if (!user.totpEnabled || !user.totpSecretEncrypted) {
    throw new AppError('2-step verification is not enabled.', StatusCodes.BAD_REQUEST);
  }
  const passwordValid = await user.comparePassword(String(currentPassword || ''));
  if (!passwordValid) {
    throw new AppError('Current password is incorrect.', StatusCodes.UNAUTHORIZED);
  }
  const { decryptTotpSecret, verifyTotpCode } = require('../../utils/totp');
  const secret = decryptTotpSecret(user.totpSecretEncrypted);
  if (!verifyTotpCode(secret, code)) {
    throw new AppError('Invalid authenticator verification code.', StatusCodes.BAD_REQUEST);
  }
  user.totpEnabled = false;
  user.totpSecretEncrypted = null;
  user.totpVerifiedAt = null;
  await user.save({ validateBeforeSave: false });

  const { recordAuditLog } = require('../audit/auditLog.service');
  await recordAuditLog({
    actor: user,
    actorRole: user.role,
    actorEmail: user.email,
    action: 'security.totp_disabled',
    targetType: 'User',
    targetId: user._id,
    ip: reqMeta.ip || '',
    userAgent: reqMeta.userAgent || '',
  });
  return { totpEnabled: false };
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
  getOAuthStatus,
  resolveFallbackOriginFromState,
  getGoogleAuthUrl,
  handleGoogleCallback,
  exchangeOAuthCode,
  getTotpStatus,
  setupTotp,
  enableTotp,
  disableTotp,
};
