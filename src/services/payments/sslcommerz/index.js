'use strict';

const axios = require('axios');
const crypto = require('crypto');
const { StatusCodes } = require('http-status-codes');
const env = require('../../../config/env');
const logger = require('../../../utils/logger');
const AppError = require('../../../utils/AppError');
const { sanitizeGatewayPayload, extractMaskedCardMetadata } = require('../paymentProvider.interface');

const SSL_SANDBOX_BASE = 'https://sandbox.sslcommerz.com';
const SSL_LIVE_BASE = 'https://securepay.sslcommerz.com';
const SSL_GATEWAY_TIMEOUT_MS = 25_000;

const getSSLBase = () => (env.SSLCOMMERZ_IS_LIVE ? SSL_LIVE_BASE : SSL_SANDBOX_BASE);
const md5 = (str) => crypto.createHash('md5').update(str).digest('hex');

const sanitizeGatewayText = (value, fallback, maxLen = 80) => {
  const cleaned = String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, maxLen);
};

const MULTI_CARD_MAP = {
  bkash: 'bkash',
  nagad: 'nagad',
  rocket: 'rocket',
  upay: 'upay',
  visa: 'visacard',
  mastercard: 'mastercard',
  amex: 'amex',
  card: 'visacard,mastercard,amex',
};

function verifyIPNHash(ipnData) {
  try {
    const { verify_sign, verify_key } = ipnData;
    if (!verify_sign || !verify_key) return false;
    const keys = verify_key.split(',');
    const parts = keys.map((k) => `${k}=${ipnData[k] ?? ''}`);
    parts.push(`store_passwd=${md5(env.SSLCOMMERZ_STORE_PASS)}`);
    return md5(parts.join('&')) === verify_sign;
  } catch (err) {
    logger.error('IPN hash verification error', { err: err.message });
    return false;
  }
}

function resolveMultiCardName(paymentChannel, providerCode) {
  const code = String(providerCode || '').trim().toLowerCase();
  if (code && MULTI_CARD_MAP[code]) return MULTI_CARD_MAP[code];
  if (paymentChannel === 'card') return MULTI_CARD_MAP.card;
  return '';
}

async function initPayment({
  order,
  user,
  tranId,
  successUrl,
  failUrl,
  cancelUrl,
  ipnUrl,
  returnOrigin,
  paymentChannel = null,
  providerCode = '',
  paymentMethodLabel = '',
}) {
  if (!env.PAYMENT_SSLCOMMERZ_ENABLED) {
    throw new AppError('SSLCommerz payment gateway is currently disabled.', StatusCodes.NOT_FOUND);
  }
  const totalAmount = Number(order?.pricing?.total ?? 0);
  if (!Number.isFinite(totalAmount) || totalAmount < 10) {
    throw new AppError('SSLCommerz online payment requires a minimum order total of BDT 10.', StatusCodes.BAD_REQUEST);
  }

  const baseUrl = getSSLBase();
  const customerName = sanitizeGatewayText(order.shippingAddress?.recipientName || user?.name, 'Customer', 50);
  const customerEmail = sanitizeGatewayText(
    user?.email || order.shippingAddress?.email || order.guestEmail,
    'customer@berafashion.com',
    80,
  );
  const customerPhone = sanitizeGatewayText(order.shippingAddress?.phone || user?.phone, '01700000000', 20);
  const streetLine = sanitizeGatewayText(order.shippingAddress?.addressLine1, 'Dhaka', 100);
  const cityName = sanitizeGatewayText(order.shippingAddress?.city, 'Dhaka', 50);
  const divisionName = sanitizeGatewayText(order.shippingAddress?.division, 'Dhaka', 50);
  const postcode = sanitizeGatewayText(order.shippingAddress?.postalCode, '1000', 16);
  const multiCardName = resolveMultiCardName(paymentChannel, providerCode);

  const formFields = {
    store_id: env.SSLCOMMERZ_STORE_ID,
    store_passwd: env.SSLCOMMERZ_STORE_PASS,
    total_amount: totalAmount.toFixed(2),
    currency: 'BDT',
    tran_id: tranId,
    success_url: successUrl,
    fail_url: failUrl,
    cancel_url: cancelUrl,
    ipn_url: ipnUrl,
    cus_name: customerName,
    cus_email: customerEmail,
    cus_add1: streetLine,
    cus_add2: sanitizeGatewayText(order.shippingAddress?.addressLine2, '', 100),
    cus_city: cityName,
    cus_state: divisionName,
    cus_postcode: postcode,
    cus_country: 'Bangladesh',
    cus_phone: customerPhone,
    ship_name: customerName,
    ship_add1: streetLine,
    ship_city: cityName,
    ship_state: divisionName,
    ship_postcode: postcode,
    ship_country: 'Bangladesh',
    shipping_method: 'Courier',
    num_of_item: String(order.items?.length || 1),
    product_name: 'BERA FASHION Order',
    product_category: 'Fashion & Clothing',
    product_profile: 'general',
    product_amount: totalAmount.toFixed(2),
    value_a: String(order._id),
    value_b: returnOrigin,
    ...(paymentChannel ? { value_c: paymentChannel } : {}),
    ...(paymentMethodLabel ? { value_d: sanitizeGatewayText(paymentMethodLabel, '', 60) } : {}),
    ...(multiCardName ? { multi_card_name: multiCardName } : {}),
  };

  const payload = new URLSearchParams(formFields);

  logger.info('Initiating SSLCommerz payment', {
    tranId,
    orderId: order._id,
    channel: paymentChannel || 'default',
    providerCode: providerCode || 'all',
  });

  let response;
  try {
    response = await axios.post(
      `${baseUrl}/gwprocess/v4/api.php`,
      payload.toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: SSL_GATEWAY_TIMEOUT_MS },
    );
  } catch (err) {
    logger.error('SSLCommerz HTTP request failed', { tranId, orderId: order._id, err: err.message });
    throw new AppError(
      'Unable to reach SSLCommerz payment gateway right now. Please try again in a moment.',
      StatusCodes.BAD_GATEWAY,
    );
  }

  const { data } = response;
  if (!data || data.status !== 'SUCCESS' || !data.GatewayPageURL) {
    const gatewayReason = sanitizeGatewayText(data?.failedreason, '', 140);
    logger.error('SSLCommerz init failed', { tranId, status: data?.status, reason: gatewayReason });
    throw new AppError(
      gatewayReason
        ? `SSLCommerz rejected the session: ${gatewayReason}`
        : 'Payment gateway initialization failed. Please try again.',
      StatusCodes.BAD_GATEWAY,
    );
  }

  return {
    gatewayUrl: data.GatewayPageURL,
    sessionkey: data.sessionkey || '',
    tranId,
  };
}

async function verifyCallback(sslData, { payment, order, requireSignature = false }) {
  if (!env.PAYMENT_SSLCOMMERZ_ENABLED) {
    return { valid: false, reason: 'gateway_disabled', markFailed: false };
  }
  const { val_id, status } = sslData || {};
  const hasSignature = Boolean(sslData?.verify_sign && sslData?.verify_key);
  if ((requireSignature || hasSignature) && !verifyIPNHash(sslData)) {
    return { valid: false, reason: 'invalid_ipn_hash', markFailed: false };
  }

  const normalizedStatus = String(status || '').trim().toUpperCase();
  if (!['VALID', 'VALIDATED', 'SUCCESS'].includes(normalizedStatus) || !val_id) {
    return { valid: false, reason: 'invalid_callback_status', markFailed: true, note: 'Payment status invalid from SSLCommerz' };
  }

  let validationResp;
  try {
    validationResp = await axios.get(`${getSSLBase()}/validator/api/validationserverAPI.php`, {
      params: { val_id, store_id: env.SSLCOMMERZ_STORE_ID, store_passwd: env.SSLCOMMERZ_STORE_PASS, v: 1, format: 'json' },
      timeout: SSL_GATEWAY_TIMEOUT_MS,
    });
  } catch (err) {
    logger.error('SSLCommerz validation API error', { err: err.message });
    throw new AppError('Could not validate payment with gateway.', StatusCodes.BAD_GATEWAY);
  }

  const validationData = validationResp.data;
  const validationCurrency = String(validationData?.currency_type || validationData?.currency || '').trim().toUpperCase();
  const suppliedCurrencies = [validationData?.currency_type, validationData?.currency].filter((value) => value != null && value !== '');
  const currencyValid = validationCurrency === 'BDT' && suppliedCurrencies.every((currency) => String(currency).trim().toUpperCase() === 'BDT');

  if (!validationData || !['VALID', 'VALIDATED'].includes(validationData.status)) {
    return { valid: false, reason: 'invalid_gateway_status', markFailed: true, note: 'Gateway validation returned invalid status' };
  }
  if (validationData.tran_id !== payment.transactionId) {
    return { valid: false, reason: 'transaction_id_mismatch', markFailed: true, note: 'Gateway transaction ID mismatch' };
  }
  if (!currencyValid) {
    return { valid: false, reason: 'currency_mismatch', markFailed: true, note: 'Gateway currency mismatch' };
  }

  const gatewayAmount = Number(validationData.amount);
  const orderAmount = Number(order.pricing.total);
  if (!Number.isFinite(gatewayAmount) || !Number.isFinite(orderAmount) || Math.round(gatewayAmount * 100) !== Math.round(orderAmount * 100)) {
    return { valid: false, reason: 'amount_mismatch', markFailed: true, note: 'Amount mismatch detected' };
  }

  const maskedCard = extractMaskedCardMetadata(validationData, payment.paymentMethodLabel);
  const sanitizedGatewayResponse = sanitizeGatewayPayload(validationData);

  return {
    valid: true,
    valId: val_id,
    maskedCard,
    sanitizedGatewayResponse,
  };
}

module.exports = {
  name: 'sslcommerz',
  initPayment,
  verifyCallback,
  verifyIPNHash,
};
