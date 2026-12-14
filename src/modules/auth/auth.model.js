"use strict";

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const env = require("../../config/env");

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
      maxlength: 100,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: [function () { return this.authProvider !== "google"; }, "Password is required"],
      minlength: 8,
      select: false,
    },
    authProvider: { type: String, enum: ["local", "google"], default: "local" },
    googleId: { type: String, default: null, index: true },
    role: { type: String, enum: ["customer","admin"], default: "customer" },
    adminPermissions: {
      canAccessAdvancedAdmin: { type: Boolean },
      canManagePaymentSettings: { type: Boolean },
      canPermanentlyDeleteOrders: { type: Boolean },
    },

    isEmailVerified: { type: Boolean, default: false },
    isBlocked: { type: Boolean, default: false },
    avatar: { type: String, default: null },
    avatarPublicId: { type: String, default: null, select: false },
    phone: { type: String, default: null },
    bio: { type: String, trim: true, maxlength: 500, default: '' },

    // Two-factor authentication (recommended for Owner accounts) and payment-settings lock state.
    totpEnabled: { type: Boolean, default: false },
    totpSecretEncrypted: { type: String, default: null, select: false },
    totpVerifiedAt: { type: Date, default: null },
    paymentSettingsLocked: { type: Boolean, default: false },
    paymentSettingsLockedAt: { type: Date, default: null },
    paymentSettingsLockReason: { type: String, trim: true, default: null },
    failedPasswordAttempts: { type: Number, default: 0, select: false },
    passwordActionLockedUntil: { type: Date, default: null, select: false },

    // Exclude tokens from responses.
    emailVerificationToken: { type: String, select: false },
    emailVerificationTokenExpires: { type: Date, select: false },
    passwordResetToken: { type: String, select: false },
    passwordResetTokenExpires: { type: Date, select: false },
    refreshTokens: { type: [String], select: false, default: [] },

    lastLogin: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.password;
        delete ret.refreshTokens;
        delete ret.emailVerificationToken;
        delete ret.emailVerificationTokenExpires;
        delete ret.passwordResetToken;
        delete ret.passwordResetTokenExpires;
        delete ret.totpSecretEncrypted;
        delete ret.failedPasswordAttempts;
        delete ret.passwordActionLockedUntil;
        delete ret.__v;
        return ret;
      },
    },
  },
);

userSchema.index({ role: 1 });
userSchema.index({ createdAt: -1 });

userSchema.pre("save", async function () {
  if (!this.isModified("password") || !this.password) return;
  this.password = await bcrypt.hash(
    this.password,
    env.BCRYPT_SALT_ROUNDS || 12,
  );
});

userSchema.methods.comparePassword = function (candidate) {
  if (!this.password) return false;
  return bcrypt.compare(candidate, this.password);
};

// Return the raw token once; store only its hash.
userSchema.methods.createPasswordResetToken = function () {
  const raw = crypto.randomBytes(32).toString("hex");
  this.passwordResetToken = crypto
    .createHash("sha256")
    .update(raw)
    .digest("hex");
  this.passwordResetTokenExpires = new Date(
    Date.now() +
      (env.PASSWORD_RESET_TOKEN_EXPIRES_IN_MINUTES || 30) * 60 * 1000,
  );
  return raw;
};

// Return the raw token once; store only its hash.
userSchema.methods.createEmailVerificationToken = function () {
  const raw = crypto.randomBytes(32).toString("hex");
  this.emailVerificationToken = crypto
    .createHash("sha256")
    .update(raw)
    .digest("hex");
  this.emailVerificationTokenExpires = new Date(
    Date.now() + (env.EMAIL_VERIFICATION_EXPIRES_HOURS || 24) * 60 * 60 * 1000,
  );
  return raw;
};

userSchema.methods.createEmailVerificationOtp = function () {
  const otp = crypto.randomInt(100000, 1000000).toString();
  this.emailVerificationToken = crypto
    .createHash("sha256")
    .update(otp)
    .digest("hex");
  this.emailVerificationTokenExpires = new Date(
    Date.now() + (env.OTP_EXPIRES_IN_MINUTES || 10) * 60 * 1000,
  );
  return otp;
};

userSchema.statics.findByEmail = function (email) {
  return this.findOne({ email: email.toLowerCase().trim() });
};

module.exports = mongoose.model("User", userSchema);
