'use strict';

const cloudinary = require('cloudinary').v2;
const env = require('./env');
const logger = require('../utils/logger');
const AppError = require('../utils/AppError');
const { StatusCodes } = require('http-status-codes');
const { optimizeImageBuffer } = require('../utils/uploadMiddleware');

cloudinary.config({
  cloud_name: env.CLOUDINARY_CLOUD_NAME,
  api_key: env.CLOUDINARY_API_KEY,
  api_secret: env.CLOUDINARY_API_SECRET,
  secure: true,
});

// Upload image (automatically compresses MB images down to lightweight WebP KB before upload).
async function uploadImage(buffer, folder, publicId) {
  try {
    const folderStr = String(folder || '').toLowerCase();
    const maxWidth = folderStr.includes('banner') ? 1600 : folderStr.includes('avatar') ? 512 : 1200;
    const quality = folderStr.includes('banner') ? 80 : 78;
    const optimizedBuffer = await optimizeImageBuffer(buffer, { maxWidth, quality });

    const options = {
      folder,
      resource_type: 'image',
      quality: 'auto:good',
      fetch_format: 'auto',
      ...(publicId ? { public_id: publicId, overwrite: true } : {}),
    };

    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(options, (error, response) => {
        if (error) return reject(error);
        resolve(response);
      });

      stream.end(optimizedBuffer);
    });

    logger.info('Image uploaded to Cloudinary', {
      publicId: result.public_id,
      uploadedKB: Math.round(optimizedBuffer.length / 1024),
    });

    return {
      url: result.secure_url,
      publicId: result.public_id,
      width: result.width,
      height: result.height,
      format: result.format,
    };
  } catch (err) {
    logger.error('Cloudinary upload failed', { error: err.message });
    throw new AppError('Image upload failed. Please try again.', StatusCodes.INTERNAL_SERVER_ERROR);
  }
}

async function deleteImage(publicId) {
  try {
    const result = await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
    logger.info('Image deleted from Cloudinary', { publicId, result: result.result });
    return result;
  } catch (err) {
    logger.error('Cloudinary delete failed', { publicId, error: err.message });
    throw new AppError('Image deletion failed. Please try again.', StatusCodes.INTERNAL_SERVER_ERROR);
  }
}

function getImageUrl(publicId, transformations = {}) {
  return cloudinary.url(publicId, {
    secure: true,
    fetch_format: 'auto',
    quality: 'auto',
    ...transformations,
  });
}

module.exports = { cloudinary, uploadImage, deleteImage, getImageUrl };
