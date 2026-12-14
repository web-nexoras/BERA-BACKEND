'use strict';

const SENSITIVE_GATEWAY_KEYS = [
  'cardNumber',
  'card_number',
  'pan',
  'cvc',
  'cvv',
  'cardCvc',
  'card_cvc',
  'expiry',
  'cardExpiry',
  'card_expiry',
  'expMonth',
  'expYear',
  'exp_month',
  'exp_year',
];

/**
 * Redacts raw card numbers or sensitive fields before storing or logging gateway metadata.
 */
function sanitizeGatewayPayload(raw) {
  if (!raw || typeof raw !== 'object') return raw ?? null;
  const copy = { ...raw };
  for (const key of SENSITIVE_GATEWAY_KEYS) {
    if (key in copy) {
      delete copy[key];
    }
  }
  if (typeof copy.card_no === 'string' && copy.card_no.trim()) {
    const digits = copy.card_no.replace(/\D/g, '');
    copy.card_no = digits.length >= 4 ? `****${digits.slice(-4)}` : '****';
  }
  return copy;
}

/**
 * Extracts only gateway-supplied masked card metadata (never raw PAN/CVC/expiry).
 */
function extractMaskedCardMetadata(gatewayData, fallbackBrand = '') {
  const rawCard = String(gatewayData?.card_no ?? '').replace(/\D/g, '');
  const last4 = rawCard.length >= 4 ? rawCard.slice(-4) : '';
  const brand = String(
    gatewayData?.card_brand || gatewayData?.card_issuer || gatewayData?.card_type || fallbackBrand || '',
  )
    .trim()
    .slice(0, 60);

  if (!last4 && !brand) return undefined;
  return {
    ...(last4 ? { last4 } : {}),
    ...(brand ? { brand } : {}),
  };
}

/**
 * Ensures any payload submitted to our backend rejects raw credit/debit card details.
 */
function assertNoRawCardFields(obj) {
  if (!obj || typeof obj !== 'object') return;
  const stack = [obj];
  const forbidden = new Set(SENSITIVE_GATEWAY_KEYS.map((k) => k.toLowerCase()));
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [key, value] of Object.entries(current)) {
      if (forbidden.has(key.toLowerCase())) {
        return key;
      }
      if (value && typeof value === 'object') {
        stack.push(value);
      }
    }
  }
  return null;
}

module.exports = {
  SENSITIVE_GATEWAY_KEYS,
  sanitizeGatewayPayload,
  extractMaskedCardMetadata,
  assertNoRawCardFields,
};
