'use strict';

const dns = require('dns').promises;
const { StatusCodes } = require('http-status-codes');
const AppError = require('./AppError');
const env = require('../config/env');

// Common disposable / temporary inbox providers blocked from signing up.
const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  '20minutemail.com',
  'burnermail.io',
  'dispostable.com',
  'dropmail.me',
  'emailondeck.com',
  'fakeinbox.com',
  'fakemail.net',
  'getairmail.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'inboxbear.com',
  'mailcatch.com',
  'maildrop.cc',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mintemail.com',
  'mohmal.com',
  'mytemp.email',
  'nada.email',
  'sharklasers.com',
  'spamgourmet.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

const BLOCKED_TEST_DOMAINS = new Set([
  'example.com',
  'example.net',
  'example.org',
  'invalid',
  'localhost',
  'test.com',
]);

const COMMON_DOMAIN_TYPOS = {
  'gamil.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'hotmai.com': 'hotmail.com',
  'hotmal.com': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
  'outlok.com': 'outlook.com',
  'outllok.com': 'outlook.com',
  'yaho.com': 'yahoo.com',
  'yahoo.co': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yhoo.com': 'yahoo.com',
};

function getDomain(email) {
  const parts = String(email || '').trim().toLowerCase().split('@');
  return parts.length === 2 ? parts[1] : '';
}

/**
 * Checks email syntax, typo suggestions, and disposable domain lists.
 * Returns `{ valid: true }` or `{ valid: false, reason: string }`.
 */
function checkEmailPolicy(email) {
  const domain = getDomain(email);
  if (!domain || !domain.includes('.')) {
    return { valid: false, reason: 'Please provide a valid email address.' };
  }

  const suggested = COMMON_DOMAIN_TYPOS[domain];
  if (suggested) {
    return {
      valid: false,
      reason: `Please check your email domain. Did you mean @${suggested}?`,
    };
  }

  if (DISPOSABLE_DOMAINS.has(domain)) {
    return {
      valid: false,
      reason: 'Temporary or disposable email addresses are not allowed. Please use a permanent email.',
    };
  }

  const allowTestDomain = env.NODE_ENV === 'test' && domain.endsWith('.test');
  if (!allowTestDomain && (BLOCKED_TEST_DOMAINS.has(domain) || domain.endsWith('.test') || domain.endsWith('.local'))) {
    return {
      valid: false,
      reason: 'Please enter a real email address.',
    };
  }

  return { valid: true };
}

async function resolveWithTimeout(promise, timeoutMs = 4000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies the email passes policy checks AND that its domain has valid DNS MX
 * (or A/AAAA) records capable of receiving mail.
 */
async function assertDeliverableEmail(email) {
  const policy = checkEmailPolicy(email);
  if (!policy.valid) {
    throw new AppError(policy.reason, StatusCodes.BAD_REQUEST);
  }

  const domain = getDomain(email);
  if (env.NODE_ENV === 'test' && domain.endsWith('.test')) {
    return;
  }

  try {
    const mxRecords = await resolveWithTimeout(dns.resolveMx(domain));
    if (Array.isArray(mxRecords) && mxRecords.length > 0 && mxRecords.some((r) => r.exchange)) {
      return;
    }
  } catch (err) {
    if (err.message === 'DNS_TIMEOUT') {
      // Do not fail signup if local DNS resolver is temporarily slow.
      return;
    }
  }

  // RFC 5321 allows fallback to A/AAAA records when no MX exists.
  try {
    const aRecords = await resolveWithTimeout(dns.resolve4(domain));
    if (Array.isArray(aRecords) && aRecords.length > 0) {
      return;
    }
  } catch (err) {
    if (err.message === 'DNS_TIMEOUT') return;
  }

  throw new AppError(
    'This email domain cannot receive mail. Please enter a valid, active email address.',
    StatusCodes.BAD_REQUEST,
  );
}

module.exports = {
  checkEmailPolicy,
  assertDeliverableEmail,
  DISPOSABLE_DOMAINS,
};
