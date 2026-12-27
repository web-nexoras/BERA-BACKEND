"use strict";

const mongoose = require("mongoose");

const ACCOUNT_TYPES = ["Personal", "PRA", "Merchant"];

const manualMethodConfigSchema = new mongoose.Schema(
  {
    number: { type: String, default: "", trim: true },
    accountType: { type: String, enum: ACCOUNT_TYPES, default: "Personal" },
    instructionsEn: { type: String, default: "", trim: true, maxlength: 600 },
    instructionsBn: { type: String, default: "", trim: true, maxlength: 600 },
    qrImageUrl: { type: String, default: "", trim: true },
    qrImagePublicId: { type: String, default: "", trim: true },
    enabled: { type: Boolean, default: false },
  },
  { _id: false },
);

const mobileProviderSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true, lowercase: true },
    name: { type: String, required: true, trim: true },
    gatewayCode: { type: String, required: true, trim: true, lowercase: true },
    tagline: { type: String, default: "", trim: true },
    enabled: { type: Boolean, default: true },
  },
  { _id: false },
);

const settingsSchema = new mongoose.Schema(
  {
    storeName: { type: String, default: "BERA FASHION", trim: true },
    storeLogo: { type: String, default: "" },
    storeEmail: {
      type: String,
      default: "webnexoras.bd@gmail.com",
      trim: true,
      lowercase: true,
    },
    storePhone: { type: String, default: "", trim: true },
    storeAddress: { type: String, default: "", trim: true },
    currency: { type: String, default: "BDT", trim: true, uppercase: true },

    // Shipping settings.
    deliveryChargeInsideDhaka: { type: Number, default: 80, min: 0 },
    deliveryChargeOutsideDhaka: { type: Number, default: 150, min: 0 },
    insideDhakaDistricts: { type: [String], default: () => ["Dhaka"] },
    insideDhakaAreas: { type: [String], default: () => [] },

    // Payment settings.
    sslcommerzEnabled: { type: Boolean, default: false },
    codEnabled: { type: Boolean, default: true },
    manualPaymentMethods: {
      bkash: { type: manualMethodConfigSchema, default: () => ({}) },
      nagad: { type: manualMethodConfigSchema, default: () => ({}) },
      rocket: { type: manualMethodConfigSchema, default: () => ({}) },
    },
    paymentSettingsLocked: { type: Boolean, default: false },
    paymentSettingsLastChangedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    paymentSettingsLastChangedByName: { type: String, default: "", trim: true },
    paymentSettingsLastChangedByEmail: { type: String, default: "", trim: true, lowercase: true },
    paymentSettingsLastChangedAt: { type: Date, default: null },

    // Legacy SSLCommerz setting.
    mobileBankingProviders: {
      type: [mobileProviderSchema],
      default: () => [],
    },

    // Payment and COD controls.
    manualPaymentWindowHours: { type: Number, default: 24, min: 1, max: 168 },
    maxManualPaymentAttempts: { type: Number, default: 5, min: 1, max: 20 },
    codRequireFirstOrderOtp: { type: Boolean, default: false },
    codMaxPerPhonePerDay: { type: Number, default: 3, min: 1, max: 50 },
    codMaxPerIpPerDay: { type: Number, default: 5, min: 1, max: 100 },
    codAbuseCancellationThreshold: { type: Number, default: 2, min: 1, max: 20 },
    codRequireAdvanceShipping: { type: Boolean, default: false },

    newOrderSoundEnabled: { type: Boolean, default: true },
    bannersInitialized: { type: Boolean, default: false },
    maintenanceMode: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// Keep one settings document.
settingsSchema.statics.getSettings = async function () {
  let settings = await this.findOne();
  if (!settings) settings = await this.create({});
  return settings;
};

const Settings = mongoose.model("Settings", settingsSchema);
module.exports = Settings;
