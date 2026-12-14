'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const { StatusCodes } = require('http-status-codes');

const env = require('../../config/env');
const logger = require('../../utils/logger');
const AppError = require('../../utils/AppError');
const { calculatePagination } = require('../../utils/helpers');
const { getPaymentProvider } = require('../../services/payments');
const { sanitizeGatewayPayload } = require('../../services/payments/paymentProvider.interface');

// Lazy-load models to avoid circular dependencies.
const getOrder = () => require('../order/order.model');
const getPayment = () => require('./payment.model');
const getSettings = () => require('../admin/settings.model');

const { sendOrderConfirmationEmail } = (() => {
  try { return require('../../services/email.service'); }
  catch { return { sendOrderConfirmationEmail: async () => {} }; }
})();

const generateTranId = () => {
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `NF-${Date.now()}-${rand}`;
};

const MANUAL_METHOD_META = {
  bkash: { id: 'bkash', name: 'bKash', gatewayCode: 'bkash', tagline: 'Send Money / Bangla QR' },
  nagad: { id: 'nagad', name: 'Nagad', gatewayCode: 'nagad', tagline: 'Send Money / Bangla QR' },
  rocket: { id: 'rocket', name: 'Rocket', gatewayCode: 'rocket', tagline: 'Send Money / DBBL QR' },
};

const getPublicPaymentConfig = async () => {
  const settings = await getSettings().getSettings();
  const { formatPaymentNumberDisplay } = require('../admin/paymentSettings.service');
  const gatewayEnabled = Boolean(env.PAYMENT_SSLCOMMERZ_ENABLED && settings.sslcommerzEnabled);

  const manualMethods = [];
  for (const key of ['bkash', 'nagad', 'rocket']) {
    const entry = settings.manualPaymentMethods?.[key];
    const cleanNumber = String(entry?.number || '').trim();
    if (entry?.enabled && cleanNumber) {
      manualMethods.push({
        id: key,
        name: MANUAL_METHOD_META[key].name,
        tagline: MANUAL_METHOD_META[key].tagline,
        number: cleanNumber,
        formattedNumber: formatPaymentNumberDisplay(cleanNumber),
        accountType: entry.accountType || 'Personal',
        instructionsEn: entry.instructionsEn || '',
        instructionsBn: entry.instructionsBn || '',
        qrImageUrl: entry.qrImageUrl || '',
      });
    }
  }

  return {
    gateway: gatewayEnabled ? 'sslcommerz' : null,
    sandboxMode: gatewayEnabled ? !env.SSLCOMMERZ_IS_LIVE : false,
    codEnabled: Boolean(settings.codEnabled),
    codRequireFirstOrderOtp: Boolean(settings.codRequireFirstOrderOtp),
    codRequireAdvanceShipping: Boolean(settings.codRequireAdvanceShipping),
    manualPaymentWindowHours: Number(settings.manualPaymentWindowHours || env.MANUAL_PAYMENT_WINDOW_HOURS || 24),
    deliveryChargeInsideDhaka: Number(settings.deliveryChargeInsideDhaka ?? env.SHIPPING_CHARGE_INSIDE_DHAKA ?? 80),
    deliveryChargeOutsideDhaka: Number(settings.deliveryChargeOutsideDhaka ?? env.SHIPPING_CHARGE_OUTSIDE_DHAKA ?? 150),
    sslcommerzEnabled: gatewayEnabled,
    manualMethods,
    mobileBankingProviders: gatewayEnabled
      ? (settings.mobileBankingProviders || []).map((p) => ({
          id: p.id,
          name: p.name,
          gatewayCode: p.gatewayCode,
          tagline: p.tagline || '',
          enabled: Boolean(p.enabled),
        }))
      : [],
  };
};

const resolveAllowedFrontendUrl = (candidateOrigin) => {
  if (!candidateOrigin) return env.FRONTEND_URL;
  try {
    const parsed = new URL(String(candidateOrigin));
    const origin = parsed.origin;
    if (env.isAllowedOrigin(origin)) return origin;
  } catch {
    // Ignore malformed origin values.
  }
  return env.FRONTEND_URL;
};

const resolveFrontendRedirectUrl = (payment, path, params = {}) => {
  const base = resolveAllowedFrontendUrl(payment?.gatewayResponse?.frontendUrl);
  const url = new URL(path.startsWith('/') ? path : `/${path}`, base);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
};

const isLocalHttpUrl = (value) => {
  if (!value) return false;
  try {
    const { hostname } = new URL(String(value));
    return hostname === 'localhost' || hostname === '127.0.0.1';
  } catch {
    return false;
  }
};

// Create the payment session through the registered provider and return its gateway URL.
const initSSLCommerzPayment = async (order, user, options = {}) => {
  if (!env.PAYMENT_SSLCOMMERZ_ENABLED) {
    throw new AppError('SSLCommerz payment gateway is disabled.', StatusCodes.NOT_FOUND);
  }
  const Order = getOrder();
  const Payment = getPayment();
  const gatewayName = String(options.gateway || 'sslcommerz').toLowerCase();
  const provider = getPaymentProvider(gatewayName);

  const idempotencyKey = options.idempotencyKey ? String(options.idempotencyKey).trim() : '';
  if (idempotencyKey) {
    const existing = await Payment.findOne({ order: order._id, idempotencyKey, status: 'pending' }).lean();
    if (existing?.gatewayResponse?.gatewayUrl) {
      return {
        gatewayUrl: existing.gatewayResponse.gatewayUrl,
        tranId: existing.transactionId,
        reused: true,
      };
    }
  }

  const totalAmount = Number(order?.pricing?.total ?? 0);
  const tranId = generateTranId();
  const returnOrigin = resolveAllowedFrontendUrl(options.returnOrigin);
  const useLocalCallbacks = env.NODE_ENV !== 'production' && isLocalHttpUrl(options.callbackBaseUrl);
  const callbackOrigin = useLocalCallbacks ? options.callbackBaseUrl.replace(/\/$/, '') : env.APP_URL.replace(/\/$/, '');

  const successUrl = useLocalCallbacks
    ? `${callbackOrigin}/api/v1/payments/sslcommerz/success`
    : (env.SSLCOMMERZ_SUCCESS_URL || `${callbackOrigin}/api/v1/payments/sslcommerz/success`);
  const failUrl = useLocalCallbacks
    ? `${callbackOrigin}/api/v1/payments/sslcommerz/fail`
    : (env.SSLCOMMERZ_FAIL_URL || `${callbackOrigin}/api/v1/payments/sslcommerz/fail`);
  const cancelUrl = useLocalCallbacks
    ? `${callbackOrigin}/api/v1/payments/sslcommerz/cancel`
    : (env.SSLCOMMERZ_CANCEL_URL || `${callbackOrigin}/api/v1/payments/sslcommerz/cancel`);
  const ipnUrl = env.SSLCOMMERZ_IPN_URL || `${callbackOrigin}/api/v1/payments/sslcommerz/ipn`;

  const session = await provider.initPayment({
    order,
    user,
    tranId,
    successUrl,
    failUrl,
    cancelUrl,
    ipnUrl,
    returnOrigin,
    paymentChannel: options.paymentChannel || null,
    providerCode: options.providerCode || '',
    paymentMethodLabel: options.paymentMethodLabel || '',
  });

  await Payment.findOneAndUpdate(
    { order: order._id },
    {
      $set: {
        order: order._id,
        user: user?._id || order.user || null,
        gateway: gatewayName,
        method: 'sslcommerz',
        ...(options.paymentChannel ? { paymentChannel: options.paymentChannel } : {}),
        ...(options.paymentMethodLabel ? { paymentMethodLabel: String(options.paymentMethodLabel).trim().slice(0, 60) } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        amount: totalAmount,
        currency: 'BDT',
        status: 'pending',
        transactionId: session.tranId,
        gatewayResponse: {
          sessionkey: session.sessionkey,
          gatewayUrl: session.gatewayUrl,
          frontendUrl: returnOrigin,
        },
      },
      $unset: { valId: 1, maskedCard: 1 },
    },
    { upsert: true, returnDocument: 'after' },
  );

  await Order.findByIdAndUpdate(order._id, { 'shipping.trackingNumber': session.tranId });

  logger.info('Payment gateway session created', { gateway: gatewayName, tranId: session.tranId, orderId: order._id });
  return { gatewayUrl: session.gatewayUrl, tranId: session.tranId };
};

const initiatePaymentForOrder = async (userId, orderId, options = {}) => {
  const Order = getOrder();
  const order = await Order.findOne({
    _id: orderId, user: userId, paymentMethod: 'sslcommerz',
    orderStatus: { $in: ['awaiting_payment', 'pending'] },
    paymentStatus: { $in: ['unpaid', 'pending', 'failed', 'rejected'] },
  });
  if (!order) throw new AppError('Eligible online-payment order not found.', StatusCodes.NOT_FOUND);

  const User = require('../auth/auth.model');
  const user = await User.findById(userId);
  if (!user) throw new AppError('User not found.', StatusCodes.NOT_FOUND);
  return initSSLCommerzPayment(order, user, options);
};

// Validate payment gateway callbacks server-side before marking paid.
const verifySSLCommerzPayment = async (sslData, options = {}) => {
  const Order = getOrder();
  const Payment = getPayment();
  const { tran_id, val_id, status } = sslData || {};
  const result = (ok, order = null, payment = null, reason = null) => ({ ok, order, payment, reason });

  logger.info('Verifying gateway payment', { tran_id, val_id, status });
  const payment = await Payment.findOne({ transactionId: tran_id });
  if (!payment) return result(false, null, null, 'payment_not_found');

  let order = await Order.findById(payment.order);
  if (!order) return result(false, null, payment, 'order_not_found');
  if (payment.status === 'completed') return result(true, order, payment, 'already_completed');

  const provider = getPaymentProvider(payment.gateway || 'sslcommerz');
  const verification = await provider.verifyCallback(sslData, {
    payment,
    order,
    requireSignature: Boolean(options.requireSignature),
  });

  if (!verification.valid) {
    if (verification.markFailed) {
      await _markPaymentFailed(payment, order, sslData, verification.note || verification.reason);
    } else {
      logger.warn('Payment verification rejected without state transition', { tran_id, reason: verification.reason });
    }
    return result(false, order, payment, verification.reason);
  }

  const alreadyUsed = await Payment.findOne({ valId: val_id, _id: { $ne: payment._id } });
  if (alreadyUsed) {
    logger.warn('Gateway val_id already used by another payment', { tran_id, val_id, paymentId: payment._id });
    return result(false, order, payment, 'val_id_already_used');
  }

  const persistedFrontendUrl = payment.gatewayResponse?.frontendUrl;
  const updatedPayment = await Payment.findOneAndUpdate(
    { _id: payment._id, status: { $in: ['pending', 'failed'] } },
    {
      $set: {
        status: 'completed',
        paidAt: new Date(),
        valId: val_id,
        ...(verification.maskedCard ? { maskedCard: verification.maskedCard } : {}),
        gatewayResponse: {
          ...(verification.sanitizedGatewayResponse || {}),
          ...(persistedFrontendUrl ? { frontendUrl: persistedFrontendUrl } : {}),
        },
      },
    },
    { returnDocument: 'after', runValidators: true },
  );
  if (!updatedPayment) {
    const currentPayment = await Payment.findById(payment._id);
    const currentOrder = await Order.findById(payment.order);
    return result(currentPayment?.status === 'completed', currentOrder, currentPayment, currentPayment?.status === 'completed' ? 'already_completed' : 'payment_not_pending');
  }

  payment.status = updatedPayment.status;
  payment.paidAt = updatedPayment.paidAt;
  payment.valId = updatedPayment.valId;
  payment.maskedCard = updatedPayment.maskedCard;
  payment.gatewayResponse = updatedPayment.gatewayResponse;
  order.paymentStatus = 'paid';
  order.orderStatus = 'confirmed';
  order.statusHistory.push({ status: 'confirmed', note: `Payment received via ${payment.paymentMethodLabel || 'SSLCommerz'}. Val ID: ${val_id}`, updatedAt: new Date() });
  await order.save();

  try {
    const User = require('../auth/auth.model');
    const user = await User.findById(order.user);
    if (user?.email) await sendOrderConfirmationEmail(user, order);
  } catch (emailErr) {
    logger.error('Failed to send order confirmation email', { err: emailErr.message });
  }

  logger.info('Gateway payment verified', { tran_id, orderId: order._id });
  return result(true, order, payment, null);
};

const handleSSLCommerzFail = async (sslData) => {
  const { tran_id } = sslData || {};
  const payment = await getPayment().findOne({ transactionId: tran_id });
  if (!payment) { logger.warn('handleSSLCommerzFail: payment not found', { tran_id }); return { ok: false, order: null, payment: null, reason: 'payment_not_found' }; }
  const order = await getOrder().findById(payment.order);
  if (payment.status === 'completed') return { ok: true, order, payment, reason: 'already_completed' };
  await _markPaymentFailed(payment, order, sslData, 'Payment failed at gateway');
  return { ok: false, order, payment, reason: 'payment_failed' };
};

const handleSSLCommerzCancel = async (sslData) => {
  const { tran_id } = sslData || {};
  const payment = await getPayment().findOne({ transactionId: tran_id });
  if (!payment) { logger.warn('handleSSLCommerzCancel: payment not found', { tran_id }); return { ok: false, order: null, payment: null, reason: 'payment_not_found' }; }
  const order = await getOrder().findById(payment.order);
  if (payment.status === 'completed') return { ok: true, order, payment, reason: 'already_completed' };
  await _markPaymentFailed(payment, order, sslData, 'Payment cancelled by customer');
  return { ok: false, order, payment, reason: 'payment_cancelled' };
};

// COD stays pending until delivery.
const confirmCODOrder = async (orderId) => {
  const Order = getOrder();
  const Payment = getPayment();

  const order = await Order.findById(orderId);
  if (!order) throw new AppError('Order not found.', StatusCodes.NOT_FOUND);
  if (order.paymentMethod !== 'cod') throw new AppError('Order is not a COD order.', StatusCodes.BAD_REQUEST);

  const payment = await Payment.findOneAndUpdate(
    { order: orderId },
    {
      order: orderId,
      user: order.user,
      gateway: 'cod',
      method: 'cod',
      paymentChannel: 'cod',
      paymentMethodLabel: 'Cash on Delivery',
      amount: order.pricing.total,
      currency: 'BDT',
      status: 'pending',
      transactionId: generateTranId(),
    },
    { upsert: true, returnDocument: 'after' },
  );

  order.paymentStatus = 'pending';
  order.orderStatus = 'confirmed';
  order.statusHistory.push({ status: 'confirmed', note: 'COD order confirmed. Payment to be collected on delivery.', updatedAt: new Date() });
  await order.save();

  logger.info('COD order confirmed', { orderId, tranId: payment.transactionId });
  return { order, payment };
};

const getPaymentByOrder = async (orderId) => getPayment().findOne({ order: orderId }).lean();

const getMyTransactions = async (userId, query) => {
  const Payment = getPayment();
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
  const { status, method } = query;
  const skip = (page - 1) * limit;
  const filter = { user: userId };
  if (status) filter.status = status;
  if (method) filter.method = method;

  const [payments, total] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('order', 'orderNumber pricing orderStatus').lean(),
    Payment.countDocuments(filter),
  ]);

  return { payments, pagination: calculatePagination(page, limit, total) };
};

const getAllTransactions = async (query) => {
  const Payment = getPayment();
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
  const { status, method } = query;
  const skip = (page - 1) * limit;
  const filter = {};
  if (status) filter.status = status;
  if (method) filter.method = method;

  const [payments, total] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
      .populate('order', 'orderNumber pricing orderStatus')
      .populate('user', 'name email phone')
      .lean(),
    Payment.countDocuments(filter),
  ]);

  return { payments, pagination: calculatePagination(page, limit, total) };
};

const processRefund = async (orderId, amount, adminId) => {
  const Payment = getPayment();
  const Order = getOrder();
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const payment = await Payment.findOne({ order: orderId }).session(session);
    if (!payment) throw new AppError('No payment found for this order.', StatusCodes.NOT_FOUND);
    if (payment.status !== 'completed') throw new AppError('Only completed payments can be refunded.', StatusCodes.BAD_REQUEST);

    const previousRefundAmount = Number(payment.refundAmount || 0);
    const remainingAmount = Number((payment.amount - previousRefundAmount).toFixed(2));
    const refundAmount = amount == null ? remainingAmount : Number(amount);
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
      throw new AppError('Refund amount must be greater than zero.', StatusCodes.BAD_REQUEST);
    }
    if (refundAmount > remainingAmount) throw new AppError('Refund amount exceeds remaining paid amount.', StatusCodes.BAD_REQUEST);

    const totalRefundAmount = Number((previousRefundAmount + refundAmount).toFixed(2));
    const fullyRefunded = totalRefundAmount >= Number(payment.amount);
    const updatedPayment = await Payment.findOneAndUpdate(
      { _id: payment._id, status: 'completed', refundAmount: previousRefundAmount },
      {
        $set: {
          refundAmount: totalRefundAmount,
          refundedAt: fullyRefunded ? new Date() : payment.refundedAt,
          refundStatus: fullyRefunded ? 'refunded' : 'partial',
          status: fullyRefunded ? 'refunded' : 'completed',
        },
      },
      { session, returnDocument: 'after', runValidators: true },
    );
    if (!updatedPayment) throw new AppError('Payment changed while processing the refund.', StatusCodes.CONFLICT);

    const order = await Order.findOneAndUpdate(
      { _id: orderId },
      {
        $set: { paymentStatus: fullyRefunded ? 'refunded' : 'partial_refund' },
        $push: {
          statusHistory: {
            status: fullyRefunded ? 'refunded' : 'partial_refund',
            note: 'Refund of BDT ' + refundAmount + ' processed.',
            updatedAt: new Date(),
            updatedBy: adminId,
          },
        },
      },
      { session, returnDocument: 'after' },
    );
    if (!order) throw new AppError('Order not found.', StatusCodes.NOT_FOUND);

    await session.commitTransaction();
    logger.info('Refund processed', { orderId, refundAmount, totalRefundAmount, adminId });
    return updatedPayment;
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }
};

// Mark payment failed and update the order (sanitizing gateway response first).
const _markPaymentFailed = async (payment, order, sslData, reason) => {
  let markedFailed = false;
  if (payment) {
    const sanitizedData = sanitizeGatewayPayload(sslData) || {};
    const updated = await getPayment().findOneAndUpdate(
      { _id: payment._id, status: 'pending' },
      { $set: { status: 'failed', gatewayResponse: { ...(payment.gatewayResponse || {}), ...sanitizedData } } },
      { returnDocument: 'after', runValidators: true },
    );
    if (updated) {
      markedFailed = true;
      payment.status = updated.status;
      payment.gatewayResponse = updated.gatewayResponse;
    }
  }
  if (markedFailed && order && ['awaiting_payment', 'pending'].includes(order.orderStatus)) {
    order.paymentStatus = 'failed';
    order.statusHistory.push({ status: order.orderStatus, note: `Payment failed: ${reason}`, updatedAt: new Date() });
    await order.save();
  }
  if (markedFailed) logger.warn('Payment marked as failed', { tranId: sslData?.tran_id, reason });
  return markedFailed;
};

module.exports = {
  getPublicPaymentConfig,
  initSSLCommerzPayment,
  initiatePaymentForOrder,
  verifySSLCommerzPayment,
  handleSSLCommerzFail,
  handleSSLCommerzCancel,
  resolveFrontendRedirectUrl,
  confirmCODOrder,
  getPaymentByOrder,
  getMyTransactions,
  getAllTransactions,
  processRefund,
};
