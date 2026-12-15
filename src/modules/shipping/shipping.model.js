"use strict";

const mongoose = require("mongoose");

const shippingZoneSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Zone name is required"],
      trim: true,
      unique: true,
    }, // Zone name.
    districts: { type: [String], default: [] }, // Covered districts.
    charge: {
      type: Number,
      required: [true, "Shipping charge is required"],
      min: [0, "Charge cannot be negative"],
    }, // BDT.
    estimatedDays: {
      type: String,
      required: [true, "Estimated delivery days is required"],
      trim: true,
    }, // Delivery estimate.
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

shippingZoneSchema.index({ districts: 1 });
shippingZoneSchema.index({ isActive: 1 });

const ShippingZone = mongoose.model("ShippingZone", shippingZoneSchema);
module.exports = ShippingZone;
