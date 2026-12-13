'use strict';

const multer = require('multer');
const { StatusCodes } = require('http-status-codes');
const AppError = require('./AppError');

const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];

function createSingleImageMiddleware({ fieldName = 'image', maxBytes = 5 * 1024 * 1024 } = {}) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
    fileFilter: (_req, file, cb) => {
      if (ALLOWED_IMAGE_MIME.includes(file.mimetype)) cb(null, true);
      else cb(new AppError('Only JPEG, PNG, and WebP images are allowed', StatusCodes.BAD_REQUEST), false);
    },
  }).single(fieldName);
}

module.exports = { createSingleImageMiddleware, ALLOWED_IMAGE_MIME };
