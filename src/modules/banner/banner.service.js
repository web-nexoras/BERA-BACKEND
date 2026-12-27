'use strict';

const { StatusCodes } = require('http-status-codes');
const Banner = require('./banner.model');
const { get, set, delByPattern } = require('../../config/redis');
const { uploadImage, deleteImage } = require('../../config/cloudinary');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');

const CACHE_KEY_PUBLIC = 'banners:public';
const CACHE_PATTERN = 'banners:*';
const CACHE_TTL = 300;

async function invalidateBannerCache() {
  await delByPattern(CACHE_PATTERN);
}

async function getPublicBanners() {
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
