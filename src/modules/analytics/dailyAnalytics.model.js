'use strict';

const mongoose = require('mongoose');

const dailyAnalyticsSchema = new mongoose.Schema(
  {
    dateKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    productViews: { type: Number, default: 0, min: 0 },
    addToCarts: { type: Number, default: 0, min: 0 },
    checkoutStarts: { type: Number, default: 0, min: 0 },
    orderCompletes: { type: Number, default: 0, min: 0 },
    searches: { type: Number, default: 0, min: 0 },
  },
  {
    collection: 'daily_analytics',
    timestamps: true,
    versionKey: false,
  },
);

dailyAnalyticsSchema.index({ dateKey: -1 });

const DailyAnalytics = mongoose.model('DailyAnalytics', dailyAnalyticsSchema);

module.exports = DailyAnalytics;
