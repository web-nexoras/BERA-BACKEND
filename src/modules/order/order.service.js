'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const { StatusCodes } = require('http-status-codes');
const Order = require('./order.model');
const Payment = require('../payment/payment.model');
const PaymentAttempt = require('../payment/paymentAttempt.model');
const Cart = require('../cart/cart.model');
const shippingService = require('../shipping/shipping.service');
const { reserveStock } = require('../inventory/inventory.service');
const { markCouponUsed, validateCoupon } = require('../coupon/coupon.service');
const { checkCodAbuseAndLimits } = require('./codProtection.service');
const {
  releaseOrderStockIdempotent,
  expireSingleOrderIfDue,
  expireDueOrdersBatch,
} = require('./orderExpiry.service');
const { recordAuditLog } = require('../audit/auditLog.service');
const emailService = require('../../services/email.service');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');
const env = require('../../config/env');
const { calculatePagination, getSkip, sanitizePhoneNumber, generateDailyOrderNumber } = require('../../utils/helpers');
const {
  ORDER_STATUS_TRANSITIONS,
  MANUAL_PAYMENT_METHODS,
  canTransitionOrderStatus,
  isPermanentDeleteBlocked,
} = require('../../constants/orderStateMachine');

function isDuplicateOrderNumberError(err) {
  return err?.code === 11000 && Boolean(
    err.keyPattern?.orderNumber || err.keyValue?.orderNumber || String(err.message).includes('orderNumber_1'),
  );
}

function isTransientTransactionError(err) {
  return Boolean(
    err?.hasErrorLabel?.('TransientTransactionError')
    || err?.code === 112
    || /Write conflict/i.test(String(err?.message || '')),
  );
}

function computeCartSignature(items) {
  const canonical = [...items]
    .map((i) => `${String(i.variant._id || i.variant)}:${i.quantity}`)
    .sort()
    .join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

async function computeCustomerRisk(userId, phone) {
  const orConds = [];
  if (userId) orConds.push({ user: userId });
  if (phone) orConds.push({ 'shippingAddress.phone': phone });
  if (!orConds.length) return { cancelledCount: 0, isHighRiskCustomer: false };

  const Settings = require('../admin/settings.model');
  const settings = await Settings.getSettings();
  const threshold = Number(settings.codAbuseCancellationThreshold ?? 2);
  const cancelledCount = await Order.countDocuments({
    $or: orConds,
    orderStatus: { $in: ['cancelled', 'expired'] },
  });
  return {
    cancelledCount,
    isHighRiskCustomer: cancelledCount >= threshold,
  };
}

// Reserve stock and create order atomically.
async function checkout(userId, sessionId, data, paymentOptions = {}) {
  const { shippingAddress, paymentMethod, couponCode, notes } = data;
  if (paymentMethod !== 'cod') {
    throw new AppError('Only Cash on Delivery is currently available.', StatusCodes.CONFLICT);
  }
  const Settings = require('../admin/settings.model');
  const settings = await Settings.getSettings();

  if (paymentMethod === 'sslcommerz' && !env.PAYMENT_SSLCOMMERZ_ENABLED) {
    throw new AppError('SSLCommerz payment gateway is disabled.', StatusCodes.NOT_FOUND);
  }
  if (paymentMethod === 'sslcommerz' && !settings.sslcommerzEnabled) {
    throw new AppError('Online payment is currently unavailable.', StatusCodes.CONFLICT);
  }
  if (MANUAL_PAYMENT_METHODS.includes(paymentMethod)) {
    const cfg = settings.manualPaymentMethods?.[paymentMethod];
    if (!cfg?.enabled || !cfg?.number) {
      throw new AppError(`${paymentMethod.toUpperCase()} payment is currently unavailable.`, StatusCodes.CONFLICT);
    }
  }

  const normalizedPhone = sanitizePhoneNumber(shippingAddress.phone);
  if (!normalizedPhone) throw new AppError('Please provide a valid Bangladeshi phone number.', StatusCodes.BAD_REQUEST);
  shippingAddress.phone = normalizedPhone;

  const idempotencyKey = paymentOptions.idempotencyKey ? String(paymentOptions.idempotencyKey).trim() : '';
  if (idempotencyKey && userId) {
    const existingByIdem = await Order.findOne({ user: userId, idempotencyKey, softDeleted: { $ne: true } });
    if (existingByIdem) {
      const checked = await expireSingleOrderIfDue(existingByIdem.toObject());
      if (checked.orderStatus !== 'expired') {
        const existingPayment = await Payment.findOne({ order: existingByIdem._id });
        return { order: checked, payment: existingPayment, paymentUrl: null, reused: true };
      }
    }
  }

  // A guest cart can still be active when the customer signs in. Checkout
  // requests carry the same session id as cart requests, so fall back to that
  // cart when the account cart is empty or does not exist.
  const accountCart = userId ? await Cart.findOne({ user: userId }) : null;
  const cart = (accountCart?.items?.length ? accountCart : null)
    || await Cart.findOne(userId ? { sessionId, user: null } : { sessionId })
    .populate('items.variant', 'price regularPrice stock sku size color product isActive')
    .populate('items.product', 'name images status isDeleted isActive category');

  if (accountCart?.items?.length) {
    await accountCart.populate([
      { path: 'items.variant', select: 'price regularPrice stock sku size color product isActive' },
      { path: 'items.product', select: 'name images status isDeleted isActive category' },
    ]);
  }

  if (!cart || cart.items.length === 0) throw new AppError('Your cart is empty', StatusCodes.BAD_REQUEST);

  for (const item of cart.items) {
    if (!item.product || item.product.status !== 'active' || item.product.isDeleted || item.product.isActive === false) {
      throw new AppError('A product in your cart is no longer available. Please update your cart.', StatusCodes.CONFLICT);
    }
    if (!item.variant || !item.variant.isActive || String(item.variant.product) !== String(item.product._id)) {
      throw new AppError('A product option in your cart is no longer available. Please update your cart.', StatusCodes.CONFLICT);
    }
    if (Number(item.price) !== Number(item.variant.price)) {
      throw new AppError('Prices changed, please review your cart.', StatusCodes.CONFLICT);
    }
    if (item.variant.stock < item.quantity) {
      throw new AppError('A cart item is no longer available in the requested quantity.', StatusCodes.CONFLICT);
    }
  }

  const itemsSignature = computeCartSignature(cart.items);
  // Prevent duplicate pending orders.
  if (userId && paymentMethod !== 'cod') {
    const existingOpen = await Order.findOne({
      user: userId,
      itemsSignature,
      orderStatus: 'awaiting_payment',
      paymentStatus: 'unpaid',
      softDeleted: { $ne: true },
      paymentExpiresAt: { $gt: new Date() },
    });
    if (existingOpen) {
      const existingPayment = await Payment.findOne({ order: existingOpen._id });
      await Cart.findByIdAndUpdate(cart._id, { items: [], appliedCoupon: null });
      return { order: existingOpen, payment: existingPayment, paymentUrl: null, reused: true };
    }
  }

  if (paymentMethod === 'cod') {
    await checkCodAbuseAndLimits({
      userId,
      phone: normalizedPhone,
      clientIp: paymentOptions.clientIp || '',
      settings,
    });
  }

  const checkoutItems = cart.items.map((item) => ({
    ...item.toObject(),
    price: item.variant.price,
  }));
  // Calculate totals from database values.
  const subtotal = checkoutItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const { charge: shippingCharge, zoneName } = await shippingService.getShippingCharge(
    shippingAddress.district,
    shippingAddress.area,
  );
  let discountAmount = 0;
  let couponId = null;
  if (couponCode) {
    const { coupon, discountAmount: disc } = await validateCoupon(couponCode, userId, subtotal, checkoutItems);
    discountAmount = disc;
    couponId = coupon._id;
  }
  const total = Math.max(0, subtotal + shippingCharge - discountAmount);
  const orderItems = checkoutItems.map((item) => {
    const mainImg = item.product.images?.find((i) => i.isMain) || item.product.images?.[0];
    const unitPrice = item.price;
    return {
      product: item.product._id, variant: item.variant._id, name: item.product.name,
      image: mainImg?.url || '', size: item.variant.size || '', color: item.variant.color || '',
      sku: item.variant.sku || '', quantity: item.quantity, price: unitPrice,
      totalPrice: unitPrice * item.quantity,
    };
  });

  const paymentExpiresAt = null;

  const codRequiresAdvance = false;
  const initialOrderStatus = paymentMethod === 'cod' && !codRequiresAdvance ? 'pending' : 'awaiting_payment';
  const initialPaymentStatus = paymentMethod === 'cod' && !codRequiresAdvance ? 'cod_pending' : 'unpaid';
  const orderNumber = await generateDailyOrderNumber();

  const session = await mongoose.startSession();
  let order;
  let payment;
  try {
    let committed = false;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      order = undefined;
      payment = undefined;
      try {
        session.startTransaction();
        [order] = await Order.create([{
          orderNumber,
          user: userId || null,
          guestEmail: userId ? null : (shippingAddress.email || null),
          guestPhone: userId ? null : (shippingAddress.phone || null),
          items: orderItems,
          shippingAddress,
          pricing: {
            subtotal,
            shippingCharge,
            zoneName: zoneName || '',
            discountAmount,
            couponCode: couponCode || null,
            couponId: couponId || null,
            total,
          },
          paymentMethod,
          paymentStatus: initialPaymentStatus,
          orderStatus: initialOrderStatus,
          idempotencyKey: idempotencyKey || null,
          itemsSignature,
          clientIp: paymentOptions.clientIp || '',
          codAdvanceRequiredAmount: codRequiresAdvance ? shippingCharge : 0,
          balanceDue: codRequiresAdvance ? shippingCharge : 0,
          paymentExpiresAt,
          statusHistory: [{ status: initialOrderStatus, note: 'Order created', updatedAt: new Date() }],
          notes: notes || '',
        }], { session });

        for (const item of cart.items) {
          await reserveStock(String(item.variant._id), item.quantity, session, order.orderNumber);
        }

        [payment] = await Payment.create([{
          order: order._id,
          user: userId || null,
          gateway: paymentMethod === 'cod' ? null : (paymentMethod === 'sslcommerz' ? 'sslcommerz' : null),
          method: paymentMethod,
          paymentChannel: data.paymentChannel || (paymentMethod === 'cod' ? 'cod' : 'mobile_banking'),
          paymentMethodLabel: data.paymentMethodLabel || (paymentMethod === 'cod' ? 'Cash on Delivery' : paymentMethod.toUpperCase()),
          ...(idempotencyKey ? { idempotencyKey } : {}),
          amount: total,
          status: 'pending',
        }], { session });

        if (couponId) {
          const used = await markCouponUsed(couponId, userId, session);
          if (!used) throw new AppError('This coupon is no longer available.', StatusCodes.CONFLICT);
        }
        await session.commitTransaction();
        committed = true;
        break;
      } catch (err) {
        if (session.inTransaction()) await session.abortTransaction();
        if ((isDuplicateOrderNumberError(err) || isTransientTransactionError(err)) && attempt < 5) {
          await new Promise((r) => setTimeout(r, 10 * attempt));
          continue;
        }
        throw err;
      }
    }
    if (!committed) throw new AppError('Could not create order safely; please try again.', StatusCodes.CONFLICT);
  } finally {
    await session.endSession();
  }

  await Cart.findByIdAndUpdate(cart._id, { items: [], appliedCoupon: null });
  const { delByPattern } = require('../../config/redis');
  await Promise.all([delByPattern('products:*'), delByPattern('product:*')]).catch(() => {});

  const sendConfirmationEmailSafely = async () => {
    try {
      if (userId) {
        const User = require('../auth/auth.model');
        const user = await User.findById(userId);
        if (user) await emailService.sendOrderConfirmationEmail(user, order);
      } else if (shippingAddress.email) {
        await emailService.sendOrderConfirmationEmail(
          { name: shippingAddress.recipientName, email: shippingAddress.email },
          order,
        );
      }
    } catch (e) {
      logger.error('Failed to send order confirmation email', { error: e.message });
    }
  };

  if (paymentMethod === 'cod') {
    if (process.env.NODE_ENV === 'test') {
      await sendConfirmationEmailSafely();
    } else {
      void sendConfirmationEmailSafely();
    }
  }

  logger.info('Order placed', { orderId: order._id, orderNumber: order.orderNumber, paymentMethod });
  const analyticsService = require('../analytics/analytics.service');
  for (const item of orderItems) {
    await analyticsService.trackEventSafe(
      {
        eventType: 'order_complete',
        visitorId: paymentOptions.visitorId || sessionId || (userId ? `user:${userId}` : ''),
        productId: item.product,
        variantId: item.variant,
        orderId: order._id,
        quantity: item.quantity,
        path: '/checkout',
      },
      {
        userId: userId || null,
        userRole: paymentOptions.userRole || '',
        userAgent: paymentOptions.userAgent || '',
        sessionId: sessionId || '',
      },
    );
  }
  let paymentUrl = null;
  let paymentInitFailed = false;
  let paymentInitError = null;
  if (paymentMethod === 'sslcommerz' && env.PAYMENT_SSLCOMMERZ_ENABLED) {
    try {
      const paymentService = require('../payment/payment.service');
      let user;
      if (userId) {
        const User = require('../auth/auth.model');
        user = await User.findById(userId);
      } else {
        user = { name: shippingAddress.recipientName, email: shippingAddress.email, phone: shippingAddress.phone };
      }
      const initialized = await paymentService.initSSLCommerzPayment(order, user, paymentOptions);
      paymentUrl = initialized.gatewayUrl;
      payment.transactionId = initialized.tranId;
    } catch (err) {
      paymentInitFailed = true;
      paymentInitError = err?.message || 'Unable to connect to SSLCommerz payment gateway right now.';
      logger.error('SSLCommerz initialization failed after order commit; client can retry payment', { orderId: order._id, error: paymentInitError });
    }
  }
  return { order, payment, paymentUrl, paymentInitFailed, paymentInitError };
}

async function getOrders(userId, query = {}) {
  await expireDueOrdersBatch();
  const page = parseInt(query.page) || 1;
  const limit = Math.min(parseInt(query.limit) || 10, 50);
  const skip = getSkip(page, limit);

  const filter = { user: userId, hiddenByCustomer: { $ne: true }, softDeleted: { $ne: true } };
  if (query.status) filter.orderStatus = query.status;

  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);

  return { orders, pagination: calculatePagination(page, limit, total) };
}

async function getOrderById(userId, orderId) {
  let order = await Order.findOne({ _id: orderId, user: userId, softDeleted: { $ne: true } }).lean();
  if (!order) throw new AppError('Order not found', StatusCodes.NOT_FOUND);
  order = await expireSingleOrderIfDue(order);
  const [payment, paymentAttempts] = await Promise.all([
    Payment.findOne({ order: order._id })
      .select('gateway method paymentChannel paymentMethodLabel maskedCard transactionId status paidAt')
      .lean(),
    PaymentAttempt.find({ order: order._id })
      .sort({ createdAt: -1 })
      .select('-submittedIp')
      .lean(),
  ]);
  return { ...order, paymentDetails: payment || null, paymentAttempts };
}

async function _cancelOrder(orderId, reason, updatedBy, userId = null) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const orderFilter = { _id: orderId, softDeleted: { $ne: true } };
    if (userId) orderFilter.user = userId;
    const currentOrder = await Order.findOne(orderFilter).session(session);
    if (!currentOrder) throw new AppError('Order not found', StatusCodes.NOT_FOUND);
    if (!ORDER_STATUS_TRANSITIONS[currentOrder.orderStatus]?.includes('cancelled')) {
      throw new AppError('This order cannot be cancelled at this stage', StatusCodes.BAD_REQUEST);
    }

    let paymentStatus = currentOrder.paymentStatus;
    const payment = await Payment.findOne({ order: orderId }).session(session);
    if (payment?.status === 'completed') {
      const refundPending = await Payment.findOneAndUpdate(
        { _id: payment._id, status: 'completed' },
        { $set: { refundStatus: 'pending' } },
        { session, returnDocument: 'after' },
      );
      if (!refundPending) throw new AppError('Payment changed while cancelling order.', StatusCodes.CONFLICT);
    } else if (payment && ['pending', 'failed'].includes(payment.status)) {
      await Payment.findOneAndUpdate(
        { _id: payment._id, status: payment.status },
        { $set: { status: 'cancelled' } },
        { session },
      );
    }

    const cancelledOrder = await Order.findOneAndUpdate(
      { ...orderFilter, orderStatus: currentOrder.orderStatus },
      {
        $set: {
          orderStatus: 'cancelled',
          cancelReason: reason,
          paymentStatus,
          ...(!userId && updatedBy && !currentOrder.isSeen
            ? { isSeen: true, seenAt: new Date(), seenBy: updatedBy }
            : {}),
        },
        $push: { statusHistory: { status: 'cancelled', note: reason, updatedBy, updatedAt: new Date() } },
      },
      { session, returnDocument: 'after', runValidators: true },
    );
    if (!cancelledOrder) throw new AppError('Order status changed; refresh and try again.', StatusCodes.CONFLICT);

    await PaymentAttempt.updateMany(
      { order: cancelledOrder._id, status: { $in: ['initiated', 'awaiting_verification'] } },
      { $set: { status: 'cancelled' } },
      { session },
    );
    await releaseOrderStockIdempotent(cancelledOrder, session, 'Stock released on order cancellation');
    await session.commitTransaction();
    logger.info('Order cancelled', { orderId, userId, updatedBy, paymentStatus });
    return cancelledOrder;
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }
}

async function cancelOrder(userId, orderId, reason) {
  return _cancelOrder(orderId, reason, userId, userId);
}

async function changePaymentMethod(userId, orderId, nextMethod, clientIp = '') {
  const Settings = require('../admin/settings.model');
  const settings = await Settings.getSettings();
  let order = await Order.findOne({ _id: orderId, user: userId, softDeleted: { $ne: true } });
  if (!order) throw new AppError('Order not found.', StatusCodes.NOT_FOUND);
  order = await expireSingleOrderIfDue(order);

  if (!['awaiting_payment', 'pending'].includes(order.orderStatus) || ['paid', 'overpaid', 'cod_collected', 'awaiting_verification'].includes(order.paymentStatus)) {
    throw new AppError('Payment method cannot be changed at this stage.', StatusCodes.CONFLICT);
  }

  if (nextMethod === 'cod') {
    await checkCodAbuseAndLimits({ userId, phone: order.shippingAddress?.phone, clientIp, settings });
    const nextOrderStatus = 'pending';
    const nextPayStatus = 'cod_pending';
    const updated = await Order.findByIdAndUpdate(
      order._id,
      {
        $set: {
          paymentMethod: 'cod',
          orderStatus: nextOrderStatus,
          paymentStatus: nextPayStatus,
          paymentExpiresAt: null,
          codAdvanceRequiredAmount: 0,
        },
        $push: { statusHistory: { status: nextOrderStatus, note: 'Customer switched payment method to COD', updatedBy: userId, updatedAt: new Date() } },
      },
      { returnDocument: 'after' },
    );
    await Payment.updateOne({ order: order._id }, { $set: { gateway: null, method: 'cod', paymentChannel: 'cod', paymentMethodLabel: 'Cash on Delivery', status: 'pending' } });
    return updated;
  }

  if (!MANUAL_PAYMENT_METHODS.includes(nextMethod)) {
    throw new AppError('Unsupported payment method.', StatusCodes.BAD_REQUEST);
  }
  const cfg = settings.manualPaymentMethods?.[nextMethod];
  if (!cfg?.enabled || !cfg?.number) {
    throw new AppError(`${nextMethod.toUpperCase()} is currently unavailable.`, StatusCodes.CONFLICT);
  }

  const windowHours = Number(settings.manualPaymentWindowHours || env.MANUAL_PAYMENT_WINDOW_HOURS || 24);
  const updated = await Order.findByIdAndUpdate(
    order._id,
    {
      $set: {
        paymentMethod: nextMethod,
        orderStatus: 'awaiting_payment',
        paymentStatus: order.paymentStatus === 'partial' ? 'partial' : 'unpaid',
        paymentExpiresAt: order.paymentExpiresAt || new Date(Date.now() + windowHours * 3600_000),
      },
      $push: { statusHistory: { status: 'awaiting_payment', note: `Customer switched payment method to ${nextMethod.toUpperCase()}`, updatedBy: userId, updatedAt: new Date() } },
    },
    { returnDocument: 'after' },
  );
  await Payment.updateOne(
    { order: order._id },
    { $set: { gateway: null, method: nextMethod, paymentChannel: 'mobile_banking', paymentMethodLabel: `${nextMethod.toUpperCase()}`, status: 'pending' } },
  );
  return updated;
}

async function softHideCustomerOrder(userId, orderId) {
  let order = await Order.findOne({ _id: orderId, user: userId, softDeleted: { $ne: true } });
  if (!order) throw new AppError('Order not found.', StatusCodes.NOT_FOUND);
  order = await expireSingleOrderIfDue(order);

  const neverPaid = ['unpaid', 'failed', 'rejected', 'pending'].includes(order.paymentStatus) && Number(order.receivedAmount || 0) === 0;
  const hideable = ['cancelled', 'expired'].includes(order.orderStatus) || neverPaid;
  if (!hideable) {
    throw new AppError('Only cancelled, expired, or never-paid orders can be removed from your view.', StatusCodes.CONFLICT);
  }
  const updated = await Order.findByIdAndUpdate(
    order._id,
    { $set: { hiddenByCustomer: true } },
    { returnDocument: 'after' },
  ).lean();
  return updated;
}

async function deleteMyCancelledOrder(userId, orderId, reason = '') {
  const session = await mongoose.startSession();
  let deletedSnapshot;
  try {
    session.startTransaction();
    const order = await Order.findOne({ _id: orderId, user: userId, softDeleted: { $ne: true } }).session(session);
    if (!order) throw new AppError('Order not found.', StatusCodes.NOT_FOUND);
    if (!['cancelled', 'expired'].includes(order.orderStatus) || isPermanentDeleteBlocked(order)) {
      throw new AppError('Only cancelled or expired orders can be permanently deleted.', StatusCodes.CONFLICT);
    }
    deletedSnapshot = { orderNumber: order.orderNumber, orderStatus: order.orderStatus, total: order.pricing?.total };
    await PaymentAttempt.deleteMany({ order: order._id }, { session });
    await Payment.deleteMany({ order: order._id }, { session });
    await Order.deleteOne({ _id: order._id, user: userId }, { session });
    await session.commitTransaction();
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }
  await recordAuditLog({
    actor: userId,
    actorRole: 'customer',
    action: 'order.customer_permanently_deleted',
    targetType: 'Order',
    targetId: String(orderId),
    note: String(reason).trim().slice(0, 500),
    oldValueMasked: deletedSnapshot,
  });
  return { deleted: true, orderId, orderNumber: deletedSnapshot.orderNumber };
}

async function archiveOrder(orderId, adminId, archive = true) {
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, softDeleted: { $ne: true } },
    {
      $set: archive
        ? { isArchived: true, archivedAt: now, archivedBy: adminId, isSeen: true, seenAt: now }
        : { isArchived: false, archivedAt: null, archivedBy: null },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) throw new AppError('Order not found.', StatusCodes.NOT_FOUND);
  await recordAuditLog({
    actor: adminId,
    actorRole: 'admin',
    action: archive ? 'order.archived' : 'order.restored',
    targetType: 'Order',
    targetId: String(orderId),
    note: `${archive ? 'Archived' : 'Restored'} ${updated.orderNumber}`,
  });
  return updated;
}

async function ownerPermanentDeleteOrder(orderId, ownerId, reason, reqMeta = {}) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) {
    throw new AppError('A deletion reason of at least 5 characters is required.', StatusCodes.BAD_REQUEST);
  }

  const session = await mongoose.startSession();
  let deletedSnapshot;
  try {
    session.startTransaction();
    const order = await Order.findOne({ _id: orderId, softDeleted: { $ne: true } }).session(session);
    if (!order) throw new AppError('Order not found.', StatusCodes.NOT_FOUND);
    if (isPermanentDeleteBlocked(order)) {
      throw new AppError(
        'Paid, collected, shipped, or delivered orders can never be deleted.',
        StatusCodes.FORBIDDEN,
      );
    }

    await releaseOrderStockIdempotent(order, session, 'Stock released before permanent order delete');
    deletedSnapshot = {
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      total: order.pricing?.total,
    };

    await PaymentAttempt.deleteMany({ order: order._id }, { session });
    await Payment.deleteMany({ order: order._id }, { session });
    await Order.deleteOne({ _id: order._id }, { session });
    await session.commitTransaction();
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }

  await recordAuditLog({
    actor: ownerId,
    actorRole: 'admin',
    action: 'order.owner_permanently_deleted',
    targetType: 'Order',
    targetId: String(orderId),
    ip: reqMeta.ip || '',
    userAgent: reqMeta.userAgent || '',
    oldValueMasked: deletedSnapshot,
    note: cleanReason,
  });

  return { deleted: true, orderId, ...deletedSnapshot };
}

async function getAdminOrders(query = {}) {
  await expireDueOrdersBatch();
  const page = parseInt(query.page) || 1;
  const limit = Math.min(parseInt(query.limit) || 20, 100);
  const skip = getSkip(page, limit);

  const filter = { softDeleted: { $ne: true } };
  if (query.archived === 'only') filter.isArchived = true;
  else if (query.archived !== 'include') filter.isArchived = { $ne: true };
  if (query.status) filter.orderStatus = query.status;
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
  if (query.search) filter.orderNumber = { $regex: query.search, $options: 'i' };
  if (query.startDate || query.endDate) {
    filter.createdAt = {};
    if (query.startDate) filter.createdAt.$gte = new Date(query.startDate);
    if (query.endDate) filter.createdAt.$lte = new Date(query.endDate);
  }

  const [orders, total] = await Promise.all([
    Order.find(filter).populate('user', 'name email phone').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);

  return { orders, pagination: calculatePagination(page, limit, total) };
}

async function updateOrderStatus(orderId, status, note, adminId) {
  if (status === 'cancelled') return _cancelOrder(orderId, note || 'Cancelled by admin', adminId);

  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const currentOrder = await Order.findOne({ _id: orderId, softDeleted: { $ne: true } }).session(session);
    if (!currentOrder) throw new AppError('Order not found', StatusCodes.NOT_FOUND);
    const transition = canTransitionOrderStatus(currentOrder.orderStatus, status, currentOrder);
    if (!transition.allowed) {
      throw new AppError(transition.reason, StatusCodes.BAD_REQUEST);
    }

    const now = new Date();
    const set = {
      orderStatus: status,
      isSeen: true,
      ...(!currentOrder.isSeen ? { seenAt: now, seenBy: adminId || null } : {}),
    };
    if (status === 'delivered') {
      if (currentOrder.paymentMethod === 'cod') {
        set.paymentStatus = 'cod_collected';
        set.collectedAt = now;
        set.collectedBy = adminId || null;
      }
      set['shipping.deliveredAt'] = now;
      set.returnDeadline = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    }
    if (status === 'shipped') set['shipping.shippedAt'] = now;

    if (status === 'delivered' && currentOrder.paymentMethod === 'cod') {
      await Payment.findOneAndUpdate(
        { order: orderId, status: 'pending' },
        { $set: { status: 'completed', paidAt: now } },
        { session, returnDocument: 'after' },
      );
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: orderId, orderStatus: currentOrder.orderStatus },
      { $set: set, $push: { statusHistory: { status, note: note || '', updatedBy: adminId, updatedAt: now } } },
      { session, returnDocument: 'after', runValidators: true },
    );
    if (!updatedOrder) throw new AppError('Order status changed; refresh and try again.', StatusCodes.CONFLICT);
    await session.commitTransaction();
    logger.info('Order status updated by admin', { orderId, status });
    return updatedOrder;
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    await session.endSession();
  }
}

async function getAdminOrderById(orderId, adminId = null) {
  let order = await Order.findOne({ _id: orderId, softDeleted: { $ne: true } })
    .populate('user', 'name email phone')
    .lean();
  if (!order) throw new AppError('Order not found', StatusCodes.NOT_FOUND);
  order = await expireSingleOrderIfDue(order);
  if (order.isSeen === false) {
    const seenAt = new Date();
    await Order.updateOne(
      { _id: order._id, isSeen: false },
      { $set: { isSeen: true, seenAt, ...(adminId ? { seenBy: adminId } : {}) } },
    );
    order = { ...order, isSeen: true, seenAt, ...(adminId ? { seenBy: adminId } : {}) };
  }
  const [paymentAttempts, customerRisk] = await Promise.all([
    PaymentAttempt.find({ order: order._id })
      .sort({ createdAt: -1 })
      .populate('verifiedBy', 'name email role')
      .lean(),
    computeCustomerRisk(order.user?._id || order.user, order.shippingAddress?.phone),
  ]);
  return { ...order, paymentAttempts, customerRisk };
}

async function generateInvoice(orderId) {
  const order = await Order.findOne({ _id: orderId, softDeleted: { $ne: true } }).populate('user', 'name email phone').lean();
  if (!order) throw new AppError('Order not found', StatusCodes.NOT_FOUND);

  const Settings = require('../admin/settings.model');
  const settings = await Settings.getSettings();

  return {
    invoiceNumber: `INV-${order.orderNumber}`,
    generatedAt: new Date(),
    store: { name: settings.storeName, email: settings.storeEmail, phone: settings.storePhone, address: settings.storeAddress },
    customer: order.user,
    shippingAddress: order.shippingAddress,
    order: { orderNumber: order.orderNumber, date: order.createdAt, status: order.orderStatus, paymentMethod: order.paymentMethod, paymentStatus: order.paymentStatus },
    items: order.items,
    pricing: order.pricing,
  };
}

async function trackOrder(orderNumber, phone, email) {
  const notFound = () => new AppError('Order not found', StatusCodes.NOT_FOUND);
  if (!orderNumber || (!phone && !email)) throw notFound();

  let order = await Order.findOne({ orderNumber, softDeleted: { $ne: true } }).populate('user', 'email').lean();
  if (!order) throw notFound();
  order = await expireSingleOrderIfDue(order);

  const suppliedCredentials = [];
  if (phone) {
    const suppliedPhone = sanitizePhoneNumber(String(phone));
    const storedPhone = sanitizePhoneNumber(order.shippingAddress?.phone || order.guestPhone);
    suppliedCredentials.push(Boolean(suppliedPhone && storedPhone && suppliedPhone === storedPhone));
  }
  if (email) {
    const suppliedEmail = String(email).trim().toLowerCase();
    const storedEmail = order.shippingAddress?.email || order.guestEmail || order.user?.email;
    suppliedCredentials.push(Boolean(storedEmail && suppliedEmail === String(storedEmail).trim().toLowerCase()));
  }
  if (!suppliedCredentials.length || suppliedCredentials.some((matches) => !matches)) throw notFound();

  const storedPhone = sanitizePhoneNumber(order.shippingAddress?.phone || order.guestPhone);
  const maskedPhone = storedPhone ? `${storedPhone.slice(0, 3)}****${storedPhone.slice(-4)}` : null;
  return {
    status: order.orderStatus,
    paymentStatus: order.paymentStatus,
    items: order.items.map(({ name, quantity, price, totalPrice }) => ({ name, quantity, price, totalPrice })),
    totals: {
      subtotal: order.pricing.subtotal,
      shippingCharge: order.pricing.shippingCharge,
      discountAmount: order.pricing.discountAmount,
      total: order.pricing.total,
    },
    phone: maskedPhone,
  };
}

const UNSEEN_ORDERS_FILTER = {
  isSeen: false,
  isArchived: { $ne: true },
  softDeleted: { $ne: true },
};

async function getUnseenOrdersCount() {
  const unseenCount = await Order.countDocuments(UNSEEN_ORDERS_FILTER);
  return { unseenCount };
}

async function markOrderAsSeen(orderId, adminId) {
  const existing = await Order.findById(orderId).lean();
  if (!existing) throw new AppError('Order not found', StatusCodes.NOT_FOUND);

  let updatedOrder = existing;
  if (!existing.isSeen) {
    updatedOrder = await Order.findOneAndUpdate(
      { _id: orderId, isSeen: { $ne: true } },
      { $set: { isSeen: true, seenAt: new Date(), seenBy: adminId } },
      { returnDocument: 'after' },
    ).lean();
    if (!updatedOrder) {
      updatedOrder = await Order.findById(orderId).lean();
    }
  }
  const unseenCount = await Order.countDocuments(UNSEEN_ORDERS_FILTER);
  return { order: updatedOrder, unseenCount };
}

async function markAllOrdersAsSeen(adminId) {
  const now = new Date();
  const result = await Order.updateMany(
    { isSeen: false },
    { $set: { isSeen: true, seenAt: now, seenBy: adminId } },
  );
  return { modifiedCount: result.modifiedCount ?? 0, unseenCount: 0 };
}

module.exports = {
  checkout,
  getOrders,
  getOrderById,
  cancelOrder,
  changePaymentMethod,
  softHideCustomerOrder,
  deleteMyCancelledOrder,
  archiveOrder,
  ownerPermanentDeleteOrder,
  getAdminOrders,
  getAdminOrderById,
  updateOrderStatus,
  generateInvoice,
  trackOrder,
  getUnseenOrdersCount,
  markOrderAsSeen,
  markAllOrdersAsSeen,
};
