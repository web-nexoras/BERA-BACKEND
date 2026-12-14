"use strict";

const mongoose = require("mongoose");

const DEFAULT_MOBILE_BANKING_PROVIDERS = [
  { id: "bkash", name: "bKash", gatewayCode: "bkash", tagline: "Instant wallet payment", enabled: true },
  { id: "nagad", name: "Nagad", gatewayCode: "nagad", tagline: "Quick digital wallet", enabled: true },
  { id: "rocket", name: "Rocket", gatewayCode: "rocket", tagline: "DBBL mobile banking", enabled: true },
  { id: "upay", name: "Upay", gatewayCode: "upay", tagline: "UCB mobile wallet", enabled: true },
];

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
    deliveryChargeInsideDhaka: { type: Number, default: 60, min: 0 },
    deliveryChargeOutsideDhaka: { type: Number, default: 120, min: 0 },
    sslcommerzEnabled: { type: Boolean, default: true },
    codEnabled: { type: Boolean, default: true },
    mobileBankingProviders: {
      type: [mobileProviderSchema],
      default: () => DEFAULT_MOBILE_BANKING_PROVIDERS.map((p) => ({ ...p })),
    },
    newOrderSoundEnabled: { type: Boolean, default: true },
    maintenanceMode: { type: Boolean, default: false }, // hides storefront from non-admins
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// Keep a single settings document.
settingsSchema.statics.getSettings = async function () {
  let settings = await this.findOne();
  if (!settings) settings = await this.create({});
  return settings;
};

const Settings = mongoose.model("Settings", settingsSchema);
module.exports = Settings;
