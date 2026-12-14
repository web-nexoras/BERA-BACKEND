'use strict';

const { createLogger, format, transports } = require('winston');
const path = require('path');
const fs = require('fs');

const LOG_DIR = path.resolve(process.cwd(), 'logs');
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

// Logger loads before env validation.
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';

const LOG_LEVELS = { error: 0, warn: 1, info: 2, http: 3, debug: 4 };
const LOG_COLORS = { error: 'red', warn: 'yellow', info: 'green', http: 'magenta', debug: 'white' };

require('winston').addColors(LOG_COLORS);

const timestampFormat = format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' });

const REDACTED_KEYS = new Set([
  'password',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'totpsecretencrypted',
  'cardnumber',
  'cvc',
  'cvv',
  'pin',
  'otp',
  'store_passwd',
  'verify_sign',
]);

function redactObject(value, depth = 0) {
  if (depth > 5 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => redactObject(item, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (REDACTED_KEYS.has(String(k).toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactObject(v, depth + 1);
    }
  }
  return out;
}

// Redact in place so Winston's internal Symbol keys (level/message/splat) are preserved;
// rebuilding the object via Object.entries drops them and breaks colorize().
const redactSensitiveFormat = format((info) => {
  for (const key of Object.keys(info)) {
    if (REDACTED_KEYS.has(String(key).toLowerCase())) {
      info[key] = '[REDACTED]';
    } else if (info[key] && typeof info[key] === 'object' && !(info[key] instanceof Error)) {
      info[key] = redactObject(info[key], 1);
    }
  }
  return info;
})();

const prettyConsoleFormat = format.combine(
  redactSensitiveFormat,
  format.colorize({ all: true }),
  timestampFormat,
  format.printf(({ timestamp, level, message, ...meta }) => {
    const metaStr = Object.keys(meta).length ? `\n${JSON.stringify(meta, null, 2)}` : '';
    return `[${timestamp}] ${level}: ${message}${metaStr}`;
  }),
);

const jsonFileFormat = format.combine(redactSensitiveFormat, timestampFormat, format.errors({ stack: true }), format.json());

const logger = createLogger({
  levels: LOG_LEVELS,
  level: LOG_LEVEL,
  defaultMeta: { service: 'bera-fashion-api' },
  transports: [
    new transports.Console({
      format: prettyConsoleFormat,
      silent: process.env.NODE_ENV === 'test',
    }),
    new transports.File({
      filename: path.join(LOG_DIR, 'combined.log'),
      format: jsonFileFormat,
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    }),
    new transports.File({
      filename: path.join(LOG_DIR, 'error.log'),
      level: 'error',
      format: jsonFileFormat,
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    }),
  ],
  exitOnError: false,
});

// Morgan log stream.
logger.stream = {
  write(message) {
    logger.http(message.trim());
  },
};

module.exports = logger;
