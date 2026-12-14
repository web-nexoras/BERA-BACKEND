'use strict';

const mongoose = require('mongoose');

const ANALYTICS_EVENT_TYPES = [
  'product_view',
  'add_to_cart',
  'checkout_start',
  'order_complete',
  'search',
];

const DEVICE_TYPES = ['desktop', 'mobile', 'tablet', 'unknown'];

const analyticsEventSchema = new mongoose.Schema(
  {
    eventType: {
      type: String,
      enum: ANALYTICS_EVENT_TYPES,
      required: true,
      index: true,
    },
    visitorId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      default: null,
      index: true,
    },
    variant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ProductVariant',
      default: null,
    },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
    quantity: {
      type: Number,
      default: 1,
      min: 1,
    },
    searchQuery: {
      type: String,
      trim: true,
      maxlength: 160,
      default: '',
    },
    referrer: {
      type: String,
      trim: true,
      maxlength: 512,
      default: '',
    },
    device: {
      type: String,
      enum: DEVICE_TYPES,
      default: 'unknown',
    },
    path: {
      type: String,
      trim: true,
      maxlength: 256,
      default: '',
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'events',
    versionKey: false,
  },
);

// Automatically remove raw behaviour events after 90 days.
analyticsEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });
analyticsEventSchema.index({ eventType: 1, createdAt: -1 });
analyticsEventSchema.index({ product: 1, eventType: 1, createdAt: -1 });

const AnalyticsEvent = mongoose.model('AnalyticsEvent', analyticsEventSchema);

module.exports = AnalyticsEvent;
module.exports.ANALYTICS_EVENT_TYPES = ANALYTICS_EVENT_TYPES;
module.exports.DEVICE_TYPES = DEVICE_TYPES;
