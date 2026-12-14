'use strict';

const express = require('express');
const router = express.Router();

const authController = require('./auth.controller');
const { authenticate } = require('../../middlewares/authMiddleware');
const { validateBody, validateParams } = require('../../middlewares/validateMiddleware');
const {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordParamsSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  verifyEmailOtpSchema,
  changePasswordSchema,
  refreshTokenSchema,
  logoutSchema,
  resendVerificationSchema,
  oauthExchangeSchema,
  enableTotpSchema,
  disableTotpSchema,
} = require('./auth.validation');

router.get('/oauth/providers', authController.getOAuthProviders);
router.get('/google', authController.googleLogin);
router.get('/google/callback', authController.googleCallback);
router.post('/oauth/exchange', validateBody(oauthExchangeSchema), authController.exchangeOAuthCode);

router.post('/register', validateBody(registerSchema), authController.register);

router.post('/login', validateBody(loginSchema), authController.login);

router.post('/resend-verification', validateBody(resendVerificationSchema), authController.resendVerificationEmail);
router.post('/verify-otp', validateBody(verifyEmailOtpSchema), authController.verifyEmailOtp);

router.get(
  '/verify-email/:token',
  validateParams(verifyEmailSchema),
  authController.verifyEmail,
);

router.post(
  '/forgot-password',
  validateBody(forgotPasswordSchema),
  authController.forgotPassword,
);

router.post(
  '/reset-password/:token',
  validateParams(resetPasswordParamsSchema),
  validateBody(resetPasswordSchema),
  authController.resetPassword,
);

router.post('/refresh-token', validateBody(refreshTokenSchema), authController.refreshToken);

router.post('/logout', authenticate, validateBody(logoutSchema), authController.logout);

router.put(
  '/change-password',
  authenticate,
  validateBody(changePasswordSchema),
  authController.changePassword,
);

router.get('/2fa/status', authenticate, authController.getTotpStatus);
router.post('/2fa/setup', authenticate, authController.setupTotp);
router.post('/2fa/enable', authenticate, validateBody(enableTotpSchema), authController.enableTotp);
router.post('/2fa/disable', authenticate, validateBody(disableTotpSchema), authController.disableTotp);

module.exports = router;
