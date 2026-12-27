'use strict';

const path = require('path');
const { z } = require('zod');

require('dotenv').config({ path: path.resolve(process.cwd(), '.env') });

// Map legacy env names.
const LEGACY_ALIASES = {
  MONGODB_URI: ['DB_URL'],
  APP_URL: ['BASE_URL'],
  FRONTEND_URL: ['CLIENT_URL'],
  JWT_ACCESS_SECRET: ['JWT_SEC'],
  JWT_REFRESH_SECRET: ['JWT_SEC'],
  CLOUDINARY_CLOUD_NAME: ['CLOUD_NAME'],
  CLOUDINARY_API_KEY: ['API_KEY'],
  CLOUDINARY_API_SECRET: ['API_SECRET'],
  SSLCOMMERZ_STORE_ID: ['SSL_STORE_ID'],
  SSLCOMMERZ_STORE_PASS: ['SSL_STORE_PASSWORD'],
  SSLCOMMERZ_IS_LIVE: ['SSL_IS_LIVE'],
  SSLCOMMERZ_SUCCESS_URL: ['SSL_SUCCESS_URL'],
  SSLCOMMERZ_FAIL_URL: ['SSL_FAIL_URL'],
  SSLCOMMERZ_CANCEL_URL: ['SSL_CANCEL_URL'],
  ADMIN_DEFAULT_EMAIL: ['NOTIFY_EMAIL'],
  EMAIL_PROVIDER: ['MAIL_PROVIDER'],
  EMAIL_FROM: ['MAIL_FROM', 'MAIL_FROM_ADDRESS', 'SENDER_EMAIL'],
  BREVO_API_KEY: ['BREVO_KEY', 'SENDINBLUE_API_KEY'],
};

for (const [canonical, legacyNames] of Object.entries(LEGACY_ALIASES)) {
  if (!process.env[canonical]) {
    const matched = legacyNames.find((name) => process.env[name]);
    if (matched) process.env[canonical] = process.env[matched];
  }
}

// Parse sender name and email.
function parseSenderAddress(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return { name: '', email: '' };
  const angleMatch = value.match(/^(?:"([^"]*)"|'([^']*)'|([^<]*?))?\s*<([^>]+)>$/);
  if (angleMatch) {
    const displayName = (angleMatch[1] ?? angleMatch[2] ?? angleMatch[3] ?? '').trim().replace(/^["']|["']$/g, '');
    return { name: displayName, email: angleMatch[4].trim() };
  }
  return { name: '', email: value };
}

const parsedMailFrom = parseSenderAddress(process.env.EMAIL_FROM || process.env.MAIL_FROM);
if (parsedMailFrom.email) {
  process.env.EMAIL_FROM = parsedMailFrom.email;
}
const resolvedFromName = process.env.EMAIL_FROM_NAME || parsedMailFrom.name || '';

const URL_ENV_VARS = [
  'APP_URL',
  'FRONTEND_URL',
  'SSLCOMMERZ_SUCCESS_URL',
  'SSLCOMMERZ_FAIL_URL',
  'SSLCOMMERZ_CANCEL_URL',
  'SSLCOMMERZ_IPN_URL',
];

for (const name of URL_ENV_VARS) {
  const value = process.env[name];
  if (value && !/^https?:\/\//i.test(value)) {
    process.env[name] = `http://${value}`;
  }
}

// Treat blank values as unset.
const emptyToUndefined = (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value);
const optionalEmail = (message) => z.preprocess(emptyToUndefined, z.string().email(message).optional());
const optionalUrl = () => z.preprocess(emptyToUndefined, z.string().url().optional().default(''));
const optionalString = (defaultVal = '') => z.preprocess(emptyToUndefined, z.string().optional().default(defaultVal));
const booleanFlag = (defaultVal = false) =>
  z.string().default(String(defaultVal)).transform((v) => v.toLowerCase() === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  TRUST_PROXY: z.coerce.number().int().nonnegative().default(1),
  APP_URL: z.string().url().default('http://localhost:5000'),
  FRONTEND_URL: z.string().url().default('http://localhost:3000'),
  CORS_ORIGINS: z.string().default(
    'http://localhost:3000,http://localhost:3001,http://localhost:3002,http://localhost:3003,http://127.0.0.1:3000,http://127.0.0.1:3001,http://127.0.0.1:3002,http://127.0.0.1:3003',
  ),

  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),

  GOOGLE_CLIENT_ID: optionalString(''),
  GOOGLE_CLIENT_SECRET: optionalString(''),
  GOOGLE_CALLBACK_URL: optionalUrl(),

  REDIS_HOST: z.string().default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_PASSWORD: optionalString(''),
  REDIS_URL: optionalString(''),
  REDIS_CACHE_TTL_PRODUCTS: z.coerce.number().int().positive().default(300),
  REDIS_CACHE_TTL_CATEGORIES: z.coerce.number().int().positive().default(600),
  REDIS_CACHE_TTL_FEATURED: z.coerce.number().int().positive().default(300),
  REDIS_CACHE_TTL_BESTSELLERS: z.coerce.number().int().positive().default(300),

  CLOUDINARY_CLOUD_NAME: z.string().min(1, 'CLOUDINARY_CLOUD_NAME is required'),
  CLOUDINARY_API_KEY: z.string().min(1, 'CLOUDINARY_API_KEY is required'),
  CLOUDINARY_API_SECRET: z.string().min(1, 'CLOUDINARY_API_SECRET is required'),

  // Auto-select email provider.
  EMAIL_PROVIDER: z.enum(['auto', 'smtp', 'brevo']).default('auto'),
  EMAIL_FROM: optionalEmail('EMAIL_FROM must be a valid email address'),
  BREVO_API_KEY: optionalString(''),
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: optionalEmail('SMTP_USER must be a valid email address'),
  SMTP_PASS: optionalString(''),
  NOTIFY_EMAIL: optionalEmail('NOTIFY_EMAIL must be a valid email address'),
  EMAIL_SUPPORT_ADDRESS: z.string().email().default('webnexoras.bd@gmail.com'),

  PAYMENT_SSLCOMMERZ_ENABLED: booleanFlag(false),
  SSLCOMMERZ_STORE_ID: optionalString(''),
  SSLCOMMERZ_STORE_PASS: optionalString(''),
  SSLCOMMERZ_IS_LIVE: booleanFlag(false),
  SSLCOMMERZ_SUCCESS_URL: optionalUrl(),
  SSLCOMMERZ_FAIL_URL: optionalUrl(),
  SSLCOMMERZ_CANCEL_URL: optionalUrl(),
  SSLCOMMERZ_IPN_URL: optionalUrl(),

  JOBS_SECRET: optionalString(''),
  MANUAL_PAYMENT_WINDOW_HOURS: z.coerce.number().int().positive().default(24),
  TOTP_ENCRYPTION_KEY: optionalString(''),
  COD_OTP_PROVIDER_URL: optionalUrl(),
  COD_OTP_PROVIDER_KEY: optionalString(''),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(100),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),

  OTP_EXPIRES_IN_MINUTES: z.coerce.number().int().positive().default(10),
  EMAIL_VERIFICATION_EXPIRES_HOURS: z.coerce.number().int().positive().default(24),
  PASSWORD_RESET_TOKEN_EXPIRES_IN_MINUTES: z.coerce.number().int().positive().default(30),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(8).max(15).default(12),

  SHIPPING_CHARGE_INSIDE_DHAKA: z.coerce.number().nonnegative().default(80),
  SHIPPING_CHARGE_OUTSIDE_DHAKA: z.coerce.number().nonnegative().default(150),
  UNPAID_ORDER_CANCEL_MINUTES: z.coerce.number().int().positive().default(30),

  ADMIN_DEFAULT_EMAIL: z.string().email().default('admin@berafashion.com'),
  ADMIN_DEFAULT_PASSWORD: z.preprocess(emptyToUndefined, z.string().optional()),

  CRON_ORDER_CLEANUP: z.string().default('*/30 * * * *'),
  CRON_COUPON_EXPIRY: z.string().default('0 0 * * *'),
  CRON_INVENTORY_ALERT: z.string().default('0 9 * * *'),
  CRON_DAILY_REPORT: z.string().default('0 8 * * *'),
  CRON_CLEAR_OTPS: z.string().default('*/15 * * * *'),
  CRON_PRODUCT_PUBLISH: z.string().default('* * * * *'),
  CRON_TIMEZONE: z.string().default('Asia/Dhaka'),

  SWAGGER_ENABLED: booleanFlag(false),
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'http', 'debug']).default('info'),

  // AI Support Chat Agent (Google Gemini API)
  AI_CHAT_ENABLED: booleanFlag(true),
  GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
}).superRefine((config, ctx) => {
  const provider = config.EMAIL_PROVIDER === 'auto'
    ? (config.BREVO_API_KEY ? 'brevo' : 'smtp')
    : config.EMAIL_PROVIDER;

  const addError = (field, message) => ctx.addIssue({ code: 'custom', path: [field], message });

  if (provider === 'smtp') {
    if (!config.SMTP_USER) addError('SMTP_USER', 'SMTP_USER is required when using SMTP');
    if (!config.SMTP_PASS) addError('SMTP_PASS', 'SMTP_PASS is required when using SMTP');
  }

  if (provider === 'brevo') {
    if (!config.BREVO_API_KEY) addError('BREVO_API_KEY', 'BREVO_API_KEY is required when using Brevo');
    if (!config.EMAIL_FROM) addError('EMAIL_FROM', 'EMAIL_FROM is required for Brevo and must be a verified sender');
  }

  if (config.PAYMENT_SSLCOMMERZ_ENABLED) {
    if (!config.SSLCOMMERZ_STORE_ID) addError('SSLCOMMERZ_STORE_ID', 'SSLCOMMERZ_STORE_ID is required when PAYMENT_SSLCOMMERZ_ENABLED=true');
    if (!config.SSLCOMMERZ_STORE_PASS) addError('SSLCOMMERZ_STORE_PASS', 'SSLCOMMERZ_STORE_PASS is required when PAYMENT_SSLCOMMERZ_ENABLED=true');
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const formatted = parsed.error.issues
    .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');

  console.error(`\nEnvironment variable validation failed:\n${formatted}\n`);
  process.exit(1);
}

const env = parsed.data;

const frontendOrigin = (() => {
  try {
    return new URL(env.FRONTEND_URL).origin;
  } catch {
    return '';
  }
})();

env.CORS_ORIGINS_LIST = Array.from(new Set([
  ...env.CORS_ORIGINS.split(',').map((origin) => origin.trim().replace(/\/$/, '')).filter(Boolean),
  ...(frontendOrigin ? [frontendOrigin] : []),
]));

env.isAllowedOrigin = (origin) => {
  if (!origin) return true;
  const normalized = String(origin).trim().replace(/\/$/, '');
  if (env.CORS_ORIGINS_LIST.includes(normalized)) return true;
  if (env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
    return true;
  }
  return false;
};

env.EMAIL_FROM_NAME = resolvedFromName || 'BERA FASHION';
env.EMAIL_PROVIDER_SELECTED = env.EMAIL_PROVIDER === 'auto'
  ? (env.BREVO_API_KEY ? 'brevo' : 'smtp')
  : env.EMAIL_PROVIDER;

env.IS_PRODUCTION = env.NODE_ENV === 'production';
env.IS_DEVELOPMENT = env.NODE_ENV === 'development';

module.exports = env;
