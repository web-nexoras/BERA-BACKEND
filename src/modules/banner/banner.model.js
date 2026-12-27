'use strict';

const mongoose = require('mongoose');

const BANNER_PLACEMENTS = ['hero', 'promo_left', 'promo_right'];

const bannerSchema = new mongoose.Schema(
  {
    placement: {
      type: String,
      enum: BANNER_PLACEMENTS,
      default: 'hero',
      index: true,
    },
    eyebrow: {
      type: String,
      default: '',
      trim: true,
      maxlength: 80,
    },
    title: {
      type: String,
      required: [true, 'Banner headline is required'],
      trim: true,
      maxlength: 140,
    },
    highlight: {
      type: String,
      default: '',
      trim: true,
      maxlength: 60,
    },
    subtitle: {
      type: String,
      default: '',
      trim: true,
      maxlength: 320,
    },
    ctaLabel: {
      type: String,
      default: 'Shop now',
      trim: true,
      maxlength: 40,
    },
    ctaHref: {
      type: String,
      default: '/products',
      trim: true,
      maxlength: 240,
    },
    imageUrl: {
      type: String,
      required: [true, 'Banner image is required'],
      trim: true,
    },
    imagePublicId: {
      type: String,
      default: '',
      select: false,
    },
    sortOrder: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: true,
  },
);

bannerSchema.index({ placement: 1, isActive: 1, sortOrder: 1, createdAt: -1 });

const Banner = mongoose.model('Banner', bannerSchema);
module.exports = Banner;
module.exports.BANNER_PLACEMENTS = BANNER_PLACEMENTS;
