'use strict';

const multer = require('multer');
const sharp = require('sharp');
const { StatusCodes } = require('http-status-codes');
const AppError = require('./AppError');
const logger = require('./logger');

const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Compresses an uploaded image buffer (MB -> KB) into an optimized WebP image
 * while preserving aspect ratio and phone orientation and stripping EXIF metadata.
 */
async function optimizeImageBuffer(buffer, { maxWidth = 1200, quality = 78 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return buffer;
  try {
    const optimized = await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize({ width: maxWidth, withoutEnlargement: true })
      .webp({ quality, effort: 4 })
      .toBuffer();

    // Keep whichever is smaller (important for tiny icons)
    const finalBuffer = optimized.length < buffer.length ? optimized : buffer;
    if (buffer.length > 50 * 1024) {
      const originalKB = Math.round(buffer.length / 1024);
      const finalKB = Math.round(finalBuffer.length / 1024);
      const savedPercent = Math.max(0, Math.round(((buffer.length - finalBuffer.length) / buffer.length) * 100));
      logger.info('Image optimized before upload', { originalKB, finalKB, savedPercent });
    }
    return finalBuffer;
  } catch (err) {
    logger.warn('Image optimization skipped; using original buffer', { error: err.message });
    return buffer;
  }
}

/**
 * Express middleware that compresses req.file or req.files buffers in-place (MB -> KB).
 */
function optimizeUploadedImages({ maxWidth = 1200, quality = 78 } = {}) {
  return async (req, _res, next) => {
    try {
      const targets = [];
      if (req.file?.buffer) targets.push(req.file);
      if (Array.isArray(req.files)) {
        for (const f of req.files) {
          if (f?.buffer) targets.push(f);
        }
      } else if (req.files && typeof req.files === 'object') {
        for (const list of Object.values(req.files)) {
          if (Array.isArray(list)) {
            for (const f of list) {
              if (f?.buffer) targets.push(f);
            }
          }
        }
      }

      await Promise.all(
        targets.map(async (file) => {
          const optimized = await optimizeImageBuffer(file.buffer, { maxWidth, quality });
          if (optimized !== file.buffer) {
            file.buffer = optimized;
            file.size = optimized.length;
            file.mimetype = 'image/webp';
          }
        }),
      );
      next();
    } catch (err) {
      next(err);
    }
  };
}

function createSingleImageMiddleware({
  fieldName = 'image',
  maxBytes = 6 * 1024 * 1024,
  maxWidth = 1200,
  quality = 78,
} = {}) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
    fileFilter: (_req, file, cb) => {
      if (ALLOWED_IMAGE_MIME.includes(file.mimetype)) cb(null, true);
      else cb(new AppError('Only JPEG, PNG, and WebP images are allowed', StatusCodes.BAD_REQUEST), false);
    },
  }).single(fieldName);

  const compress = optimizeUploadedImages({ maxWidth, quality });

  return (req, res, next) => {
    upload(req, res, (err) => {
      if (err) return next(err);
      return compress(req, res, next);
    });
  };
}

module.exports = {
  createSingleImageMiddleware,
  optimizeImageBuffer,
  optimizeUploadedImages,
  ALLOWED_IMAGE_MIME,
};
