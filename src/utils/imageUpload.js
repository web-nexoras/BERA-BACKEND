"use strict";

const crypto = require("crypto");
const sharp = require("sharp");
const { StatusCodes } = require("http-status-codes");
const AppError = require("../utils/AppError");
const { uploadImage, deleteImage } = require("../config/cloudinary");

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

const FORMAT_INFO = {
  jpeg: { mime: "image/jpeg", ext: "jpg" },
  png: { mime: "image/png", ext: "png" },
  webp: { mime: "image/webp", ext: "webp" },
};

function detectMagicByteFormat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // Quickly reject SVG/XML text payloads even if disguised with .png/.jpg extension.
  const headText = buffer.subarray(0, 256).toString("utf8").trimStart().toLowerCase();
  if (headText.startsWith("<svg") || headText.startsWith("<?xml") || headText.includes("<svg")) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }

  return null;
}

async function sanitizeAndReencodeImage(buffer, options = {}) {
  const maxSizeBytes = options.maxSizeBytes ?? DEFAULT_MAX_BYTES;
  const maxDimension = options.maxDimension ?? 1400;

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError("Image file is required.", StatusCodes.BAD_REQUEST);
  }
  if (buffer.length > maxSizeBytes) {
    throw new AppError(
      `Image file must not exceed ${Math.round(maxSizeBytes / (1024 * 1024))} MB.`,
      StatusCodes.BAD_REQUEST,
    );
  }

  const magicFormat = detectMagicByteFormat(buffer);
  if (!magicFormat) {
    throw new AppError(
      "Invalid image format. Only valid JPG, PNG, or WebP files are allowed (SVG is blocked).",
      StatusCodes.BAD_REQUEST,
    );
  }

  let metadata;
  try {
    metadata = await sharp(buffer, { failOn: "error" }).metadata();
  } catch {
    throw new AppError("Corrupted or invalid image file.", StatusCodes.BAD_REQUEST);
  }

  if (!metadata || !FORMAT_INFO[metadata.format] || metadata.format !== magicFormat) {
    throw new AppError(
      "Image content does not match a permitted JPG, PNG, or WebP raster format.",
      StatusCodes.BAD_REQUEST,
    );
  }
  if (!metadata.width || !metadata.height || metadata.width > 10000 || metadata.height > 10000) {
    throw new AppError("Image dimensions are invalid.", StatusCodes.BAD_REQUEST);
  }

  // Re-encode server-side without withMetadata() so EXIF, XMP, comments, and trailing payloads are stripped.
  let pipeline = sharp(buffer).rotate().resize({
    width: maxDimension,
    height: maxDimension,
    fit: "inside",
    withoutEnlargement: true,
  });

  if (magicFormat === "jpeg") {
    pipeline = pipeline.jpeg({ quality: 88, mozjpeg: true });
  } else if (magicFormat === "png") {
    pipeline = pipeline.png({ compressionLevel: 9 });
  } else {
    pipeline = pipeline.webp({ quality: 88 });
  }

  const cleanBuffer = await pipeline.toBuffer();
  const { mime, ext } = FORMAT_INFO[magicFormat];
  const randomName = `${crypto.randomBytes(16).toString("hex")}.${ext}`;

  return {
    buffer: cleanBuffer,
    format: magicFormat,
    mimeType: mime,
    fileName: randomName,
    width: metadata.width,
    height: metadata.height,
  };
}

async function uploadHardenedImage(buffer, folder, options = {}) {
  const sanitized = await sanitizeAndReencodeImage(buffer, options);
  const randomPublicId = crypto.randomBytes(16).toString("hex");
  const uploaded = await uploadImage(sanitized.buffer, folder, randomPublicId);
  return {
    ...uploaded,
    mimeType: sanitized.mimeType,
    fileName: sanitized.fileName,
  };
}

function applySafeImageHeaders(res, mimeType) {
  res.setHeader("Content-Type", mimeType || "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'");
  res.setHeader("Cache-Control", "private, max-age=300");
}

module.exports = {
  detectMagicByteFormat,
  sanitizeAndReencodeImage,
  uploadHardenedImage,
  deleteImage,
  applySafeImageHeaders,
  DEFAULT_MAX_BYTES,
};
