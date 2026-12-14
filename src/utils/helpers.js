'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const { getDhakaDateKey } = require('./dhakaTime');

// Fallback synchronous format if called without counter: BERA-YYMMDD-XXXX
function generateOrderNumber(date = new Date()) {
  const dateKey = getDhakaDateKey(date).replace(/-/g, '').slice(2); // YYMMDD
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `BERA-${dateKey}-${suffix}`;
}

// Race-safe atomic daily sequential format: BERA-YYMMDD-0001
async function generateDailyOrderNumber(date = new Date()) {
  const Counter = require('../models/counter.model');
  const yymmdd = getDhakaDateKey(date).replace(/-/g, '').slice(2); // YYMMDD
  const seq = await Counter.nextSequence(`order:${yymmdd}`);
  return `BERA-${yymmdd}-${String(seq).padStart(4, '0')}`;
}

function calculatePagination(page, limit, total) {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.max(1, parseInt(limit, 10) || 10);
  const totalPages = Math.ceil(total / l);
  return {
    total,
    page: p,
    limit: l,
    totalPages,
    hasNextPage: p < totalPages,
    hasPrevPage: p > 1,
  };
}

function getSkip(page, limit) {
  return (Math.max(1, page) - 1) * limit;
}

function sanitizePhoneNumber(phone) {
  if (!phone) return null;
  let digits = String(phone).replace(/\D/g, '');
  if (digits.startsWith('880')) digits = digits.slice(3);
  if (!digits.startsWith('0')) digits = '0' + digits;
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}

function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === id;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

module.exports = {
  generateOrderNumber,
  generateDailyOrderNumber,
  calculatePagination,
  getSkip,
  sanitizePhoneNumber,
  isValidObjectId,
  hashToken,
};
