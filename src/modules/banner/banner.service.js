'use strict';

const { StatusCodes } = require('http-status-codes');
const Banner = require('./banner.model');
const Settings = require('../admin/settings.model');
const env = require('../../config/env');
const { get, set, delByPattern } = require('../../config/redis');
const { uploadImage, deleteImage } = require('../../config/cloudinary');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');

const CACHE_KEY_PUBLIC = 'banners:public';
const CACHE_PATTERN = 'banners:*';
const CACHE_TTL = 300;

const DEFAULT_STOREFRONT_BANNERS = [
  {
    placement: 'hero',
    eyebrow: 'The new season edit',
    title: 'Elegance, worn',
    highlight: 'every day.',
    subtitle:
      'Considered silhouettes, premium fabrics and quiet details. Discover pieces crafted for the modern wardrobe — from slow mornings to special occasions.',
    ctaLabel: 'Shop the collection',
    ctaHref: '/products',
    imageUrl: '/images/hero-banner-1.jpg',
    sortOrder: 0,
    isActive: true,
  },
  {
    placement: 'hero',
    eyebrow: 'Winter Knitwear · 2026',
    title: 'Warmth tailored to',
    highlight: 'your style.',
    subtitle:
      "Ladies cable-knit sweaters, cozy fleece sweatshirts, and refined men's high-neck turtlenecks crafted for crisp winter days.",
    ctaLabel: 'Explore winter edit',
    ctaHref: '/products?isNewArrival=true',
    imageUrl: '/images/hero-banner-2.jpg',
    sortOrder: 1,
    isActive: true,
  },
  {
    placement: 'hero',
    eyebrow: 'The BERA standard',
    title: 'Quality that moves',
    highlight: 'with you.',
    subtitle:
      'Small details make a lasting difference. Carefully selected fabrics and versatile designs, made to become part of your story.',
    ctaLabel: 'Discover our story',
    ctaHref: '/about',
    imageUrl: '/images/hero-banner-3.jpg',
    sortOrder: 2,
    isActive: true,
  },
  {
    placement: 'promo_left',
    eyebrow: 'Winter sweater edit',
    title: 'Soft knits, lasting warmth',
    highlight: '',
    subtitle:
      'Ladies cable sweaters, ribbed turtlenecks and sweet cozy sweatshirts crafted for everyday winter comfort.',
    ctaLabel: 'Discover sweaters',
    ctaHref: '/products?isNewArrival=true',
    imageUrl: 'https://images.unsplash.com/photo-1581044777550-4cfa60707c03?auto=format&fit=crop&w=1200&q=80',
    sortOrder: 0,
    isActive: true,
  },
  {
    placement: 'promo_right',
    eyebrow: 'Made with intention',
    title: 'Quality you can feel',
    highlight: '',
    subtitle:
      'Small-batch production, responsible materials and finishes made to last beyond a season.',
    ctaLabel: 'Our story',
    ctaHref: '/about',
    imageUrl: 'https://images.unsplash.com/photo-1588117305388-c2631a279f82?auto=format&fit=crop&w=1200&q=80',
    sortOrder: 0,
    isActive: true,
  },
];

async function ensureDefaultBannersInitialized() {
  if (env.NODE_ENV === 'test') return;
  const settings = await Settings.getSettings();
  if (settings.bannersInitialized) return;
  const existingCount = await Banner.countDocuments();
  if (existingCount === 0) {
    await Banner.insertMany(DEFAULT_STOREFRONT_BANNERS);
    logger.info('Initialized default storefront banners in database');
  }
  await Settings.updateOne({ _id: settings._id }, { $set: { bannersInitialized: true } });
}

async function invalidateBannerCache() {
  await delByPattern(CACHE_PATTERN);
}

async function getPublicBanners() {
  await ensureDefaultBannersInitialized();
  const cached = await get(CACHE_KEY_PUBLIC);
  if (cached) return cached;

  const docs = await Banner.find({ isActive: true })
    .sort({ sortOrder: 1, createdAt: -1 })
    .lean();

  const hero = docs.filter((b) => b.placement === 'hero');
  const promoLeft = docs.find((b) => b.placement === 'promo_left') || null;
  const promoRight = docs.find((b) => b.placement === 'promo_right') || null;

  const payload = { hero, promoLeft, promoRight, all: docs };
  await set(CACHE_KEY_PUBLIC, payload, CACHE_TTL);
  return payload;
}

async function getAdminBanners(query = {}) {
  await ensureDefaultBannersInitialized();
  const filter = {};
  if (query.placement && query.placement !== 'all') {
    filter.placement = query.placement;
  }
  return Banner.find(filter).sort({ placement: 1, sortOrder: 1, createdAt: -1 }).lean();
}

async function createBanner(data, file) {
  if (!file || !file.buffer) {
    throw new AppError('Please upload a banner image (JPG, PNG, or WebP).', StatusCodes.BAD_REQUEST);
  }

  const uploaded = await uploadImage(file.buffer, 'bera/banners');
  const count = await Banner.countDocuments({ placement: data.placement || 'hero' });

  const banner = await Banner.create({
    placement: data.placement || 'hero',
    eyebrow: data.eyebrow || '',
    title: data.title,
    highlight: data.highlight || '',
    subtitle: data.subtitle || '',
    ctaLabel: data.ctaLabel || 'Shop now',
    ctaHref: data.ctaHref || '/products',
    imageUrl: uploaded.url,
    imagePublicId: uploaded.publicId || '',
    sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : count,
    isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
  });

  await invalidateBannerCache();
  logger.info('Banner created', { id: banner._id, placement: banner.placement });
  return Banner.findById(banner._id).lean();
}

async function updateBanner(id, data, file = null) {
  const banner = await Banner.findById(id).select('+imagePublicId');
  if (!banner) {
    throw new AppError('Banner not found.', StatusCodes.NOT_FOUND);
  }

  let previousPublicId = '';
  if (file && file.buffer) {
    const uploaded = await uploadImage(file.buffer, 'bera/banners');
    previousPublicId = banner.imagePublicId || '';
    banner.imageUrl = uploaded.url;
    banner.imagePublicId = uploaded.publicId || '';
  }

  const allowedFields = [
    'placement',
    'eyebrow',
    'title',
    'highlight',
    'subtitle',
    'ctaLabel',
    'ctaHref',
    'sortOrder',
    'isActive',
  ];
  for (const field of allowedFields) {
    if (data[field] !== undefined) {
      banner[field] = data[field];
    }
  }

  await banner.save();

  if (previousPublicId && previousPublicId !== banner.imagePublicId) {
    try {
      await deleteImage(previousPublicId);
    } catch (err) {
      logger.warn('Failed deleting previous banner image', { error: err.message });
    }
  }

  await invalidateBannerCache();
  logger.info('Banner updated', { id: banner._id, placement: banner.placement });
  return Banner.findById(banner._id).lean();
}

async function reorderBanners(orderedIds) {
  const ops = orderedIds.map((id, idx) => ({
    updateOne: {
      filter: { _id: id },
      update: { $set: { sortOrder: idx } },
    },
  }));
  await Banner.bulkWrite(ops);
  await invalidateBannerCache();
  return Banner.find().sort({ placement: 1, sortOrder: 1, createdAt: -1 }).lean();
}

async function deleteBanner(id) {
  const banner = await Banner.findById(id).select('+imagePublicId');
  if (!banner) {
    throw new AppError('Banner not found.', StatusCodes.NOT_FOUND);
  }

  if (banner.imagePublicId) {
    try {
      await deleteImage(banner.imagePublicId);
    } catch (err) {
      logger.warn('Failed deleting banner image from storage', { error: err.message });
    }
  }

  await Banner.findByIdAndDelete(id);
  await invalidateBannerCache();
  logger.info('Banner deleted', { id });
}

module.exports = {
  getPublicBanners,
  getAdminBanners,
  createBanner,
  updateBanner,
  reorderBanners,
  deleteBanner,
};
