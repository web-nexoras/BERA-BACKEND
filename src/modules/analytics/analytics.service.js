'use strict';

const mongoose = require('mongoose');
const AnalyticsEvent = require('./analyticsEvent.model');
const DailyAnalytics = require('./dailyAnalytics.model');
const Product = require('../product/product.model');
const Cart = require('../cart/cart.model');
const { getDhakaDayBounds } = require('../../utils/dhakaTime');
const { StatusCodes } = require('http-status-codes');
const AppError = require('../../utils/AppError');

const ADMIN_ROLES = new Set(['admin']);

const BOT_UA_PATTERN = /(bot|crawl|spider|slurp|bingpreview|facebookexternalhit|semrush|ahrefs|mj12bot|googlebot|yandexbot|baiduspider|duckduckbot|applebot|bytespider|curl\/|wget\/|python-requests|go-http-client)/i;

const DAILY_FIELD_MAP = {
  product_view: 'productViews',
  add_to_cart: 'addToCarts',
  checkout_start: 'checkoutStarts',
  order_complete: 'orderCompletes',
  search: 'searches',
};

function isLikelyBot(userAgent = '') {
  if (!userAgent) return false;
  return BOT_UA_PATTERN.test(String(userAgent));
}

function isExcludedSession({ userRole = '', userAgent = '' }) {
  if (ADMIN_ROLES.has(String(userRole).toLowerCase())) return true;
  if (isLikelyBot(userAgent)) return true;
  return false;
}

function detectDevice(userAgent = '') {
  const ua = String(userAgent).toLowerCase();
  if (!ua) return 'unknown';
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) return 'tablet';
  if (/mobile|iphone|ipod|android|blackberry|iemobile|opera mini/i.test(ua)) return 'mobile';
  return 'desktop';
}

async function trackEvent(payload, context = {}) {
  const { userRole = '', userAgent = '', userId = null, sessionId = '' } = context;
  if (isExcludedSession({ userRole, userAgent })) {
    return { tracked: false, reason: 'excluded_session' };
  }

  const visitorId = String(payload.visitorId || sessionId || (userId ? `user:${userId}` : '')).trim();
  if (!visitorId) {
    return { tracked: false, reason: 'missing_visitor_id' };
  }

  const eventType = payload.eventType;
  const qty = Math.max(1, Math.min(99, Number(payload.quantity || 1)));
  const eventDoc = await AnalyticsEvent.create({
    eventType,
    visitorId: visitorId.slice(0, 120),
    userId: userId || null,
    product: payload.productId || null,
    variant: payload.variantId || null,
    order: payload.orderId || null,
    quantity: qty,
    searchQuery: String(payload.searchQuery || '').trim().slice(0, 160),
    referrer: String(payload.referrer || '').trim().slice(0, 512),
    device: payload.device || detectDevice(userAgent),
    path: String(payload.path || '').trim().slice(0, 256),
    createdAt: new Date(),
  });

  const { dateKey } = getDhakaDayBounds();
  const dailyField = DAILY_FIELD_MAP[eventType];
  if (dailyField) {
    await DailyAnalytics.findOneAndUpdate(
      { dateKey },
      { $inc: { [dailyField]: 1 } },
      { upsert: true },
    );
  }

  if (payload.productId && mongoose.isValidObjectId(payload.productId)) {
    if (eventType === 'product_view') {
      await Product.updateOne({ _id: payload.productId }, { $inc: { viewCount: 1 } });
    } else if (eventType === 'add_to_cart') {
      await Product.updateOne({ _id: payload.productId }, { $inc: { cartCount: qty } });
    } else if (eventType === 'order_complete') {
      await Product.updateOne({ _id: payload.productId }, { $inc: { purchaseCount: qty } });
    }
  }

  return { tracked: true, eventId: eventDoc._id };
}

async function trackEventSafe(payload, context = {}) {
  try {
    return await trackEvent(payload, context);
  } catch {
    return { tracked: false, reason: 'error' };
  }
}

async function linkVisitorToUser(visitorId, userId, role = 'customer') {
  if (!visitorId || !userId || ADMIN_ROLES.has(String(role).toLowerCase())) {
    return { linked: 0 };
  }
  const cleanVisitorId = String(visitorId).trim().slice(0, 120);
  if (!cleanVisitorId) return { linked: 0 };
  const result = await AnalyticsEvent.updateMany(
    { visitorId: cleanVisitorId, userId: null },
    { $set: { userId } },
  );
  return { linked: Number(result.modifiedCount || 0) };
}

async function getAdminAnalyticsOverview({ days = 30, abandonedAfterMinutes = 30 } = {}) {
  const safeDays = Math.max(1, Math.min(90, Number(days) || 30));
  const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
  const { dateKey: startKey } = getDhakaDayBounds(since);
  const abandonedCutoff = new Date(Date.now() - Math.max(0, Number(abandonedAfterMinutes) || 0) * 60 * 1000);

  const [dailyRows, viewedNotPurchasedRaw, rawCarts, topSearches, visitorDaily] = await Promise.all([
    DailyAnalytics.find({ dateKey: { $gte: startKey } }).sort({ dateKey: 1 }).lean(),
    Product.find({ isDeleted: false, viewCount: { $gt: 0 } })
      .sort({ viewCount: -1 })
      .limit(40)
      .select('name slug sku basePrice salePrice images viewCount cartCount purchaseCount')
      .lean(),
    Cart.find({
      'items.0': { $exists: true },
      updatedAt: { $lte: abandonedCutoff },
    })
      .populate('user', 'name email phone role')
      .sort({ updatedAt: -1 })
      .limit(30)
      .lean(),
    AnalyticsEvent.aggregate([
      {
        $match: {
          eventType: 'search',
          searchQuery: { $ne: '' },
          createdAt: { $gte: since },
        },
      },
      {
        $group: {
          _id: { $toLower: '$searchQuery' },
          count: { $sum: 1 },
          lastSearchedAt: { $max: '$createdAt' },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 12 },
    ]),
    AnalyticsEvent.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: {
        _id: {
          dateKey: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'Asia/Dhaka' } },
          visitorId: '$visitorId',
        },
      } },
      { $group: { _id: '$_id.dateKey', uniqueVisitors: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
  ]);

  const visitorsByDay = new Map(visitorDaily.map((row) => [row._id, row.uniqueVisitors]));
  const dailyWithVisitors = dailyRows.map((row) => ({ ...row, uniqueVisitors: visitorsByDay.get(row.dateKey) || 0 }));

  const summary = dailyRows.reduce(
    (acc, row) => ({
      productViews: acc.productViews + Number(row.productViews || 0),
      addToCarts: acc.addToCarts + Number(row.addToCarts || 0),
      checkoutStarts: acc.checkoutStarts + Number(row.checkoutStarts || 0),
      orderCompletes: acc.orderCompletes + Number(row.orderCompletes || 0),
      searches: acc.searches + Number(row.searches || 0),
    }),
    { productViews: 0, addToCarts: 0, checkoutStarts: 0, orderCompletes: 0, searches: 0 },
  );

  const viewedNotPurchased = viewedNotPurchasedRaw
    .filter((product) => Number(product.viewCount || 0) > Number(product.purchaseCount || 0))
    .slice(0, 15)
    .map((product) => ({
      _id: product._id,
      name: product.name,
      slug: product.slug,
      sku: product.sku,
      image: product.images?.find((img) => img.isMain)?.url || product.images?.[0]?.url || '',
      price: Number(product.salePrice ?? product.basePrice ?? 0),
      viewCount: Number(product.viewCount || 0),
      cartCount: Number(product.cartCount || 0),
      purchaseCount: Number(product.purchaseCount || 0),
    }));

  const abandonedCarts = rawCarts
    .filter((cart) => !cart.user || !ADMIN_ROLES.has(String(cart.user.role || '').toLowerCase()))
    .slice(0, 15)
    .map((cart) => {
      const subtotal = (cart.items || []).reduce(
        (sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 1),
        0,
      );
      const itemCount = (cart.items || []).reduce((sum, item) => sum + Number(item.quantity || 1), 0);
      return {
        _id: cart._id,
        customerName: cart.user?.name || 'Guest shopper',
        customerEmail: cart.user?.email || null,
        customerPhone: cart.user?.phone || null,
        sessionId: cart.sessionId || null,
        itemCount,
        subtotal,
        items: (cart.items || []).slice(0, 4).map((item) => ({
          name: item.name,
          quantity: item.quantity,
          price: item.price,
          size: item.size,
          color: item.color,
        })),
        updatedAt: cart.updatedAt,
      };
    });

  return {
    days: safeDays,
    summary: {
      ...summary,
      viewToOrderRate:
        summary.productViews > 0
          ? Number(((summary.orderCompletes / summary.productViews) * 100).toFixed(2))
          : 0,
      abandonedCartCount: abandonedCarts.length,
    },
    daily: dailyWithVisitors,
    viewedNotPurchased,
    abandonedCarts,
    topSearches: topSearches.map((item) => ({
      query: item._id,
      count: item.count,
      lastSearchedAt: item.lastSearchedAt,
    })),
  };
}

async function getProductAnalytics(productId) {
  const product = await Product.findOne({ _id: productId, isDeleted: false })
    .select('name sku slug viewCount cartCount purchaseCount totalSold')
    .lean();
  if (!product) {
    throw new AppError('Product not found', StatusCodes.NOT_FOUND);
  }

  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const recentAgg = await AnalyticsEvent.aggregate([
    {
      $match: {
        product: new mongoose.Types.ObjectId(productId),
        createdAt: { $gte: since30d },
      },
    },
    {
      $group: {
        _id: '$eventType',
        count: { $sum: '$quantity' },
      },
    },
  ]);

  const recentMap = Object.fromEntries(recentAgg.map((entry) => [entry._id, entry.count]));
  const viewCount = Number(product.viewCount || 0);
  const cartCount = Number(product.cartCount || 0);
  const purchaseCount = Number(product.purchaseCount || 0);

  return {
    productId: product._id,
    name: product.name,
    sku: product.sku,
    viewCount,
    cartCount,
    purchaseCount,
    totalSold: Number(product.totalSold || 0),
    addToCartRate: viewCount > 0 ? Number(((cartCount / viewCount) * 100).toFixed(2)) : 0,
    conversionRate: viewCount > 0 ? Number(((purchaseCount / viewCount) * 100).toFixed(2)) : 0,
    recent30d: {
      views: Number(recentMap.product_view || 0),
      addToCarts: Number(recentMap.add_to_cart || 0),
      purchases: Number(recentMap.order_complete || 0),
    },
  };
}

async function getAdminVisitors({ page = 1, limit = 20, days = 30 } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const since = new Date(Date.now() - Math.min(90, Number(days) || 30) * 86400000);
  const basePipeline = [
    { $match: { createdAt: { $gte: since } } },
    { $group: {
      _id: '$visitorId',
      userId: { $last: '$userId' },
      lastSeenAt: { $max: '$createdAt' },
      events: { $sum: 1 },
      productViews: { $sum: { $cond: [{ $eq: ['$eventType', 'product_view'] }, 1, 0] } },
    } },
    { $sort: { lastSeenAt: -1 } },
  ];
  const [result] = await AnalyticsEvent.aggregate([
    ...basePipeline,
    { $facet: {
      rows: [
        { $skip: (safePage - 1) * safeLimit },
        { $limit: safeLimit },
        { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'user' } },
        { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
        { $project: { visitorId: '$_id', _id: 0, userId: 1, name: '$user.name', email: '$user.email', lastSeenAt: 1, events: 1, productViews: 1 } },
      ],
      total: [{ $count: 'count' }],
    } },
  ]);
  const total = result?.total?.[0]?.count || 0;
  return {
    visitors: result?.rows || [],
    pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit), hasNextPage: safePage * safeLimit < total, hasPrevPage: safePage > 1 },
    days: Math.min(90, Number(days) || 30),
  };
}

async function getAdminTopProducts({ page = 1, limit = 10 } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 10));
  const filter = { isDeleted: false, viewCount: { $gt: 0 } };
  const [products, total] = await Promise.all([
    Product.find(filter)
      .sort({ viewCount: -1, _id: 1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .select('name slug sku images basePrice salePrice viewCount cartCount purchaseCount')
      .lean(),
    Product.countDocuments(filter),
  ]);
  return {
    products: products.map((product) => ({
      ...product,
      image: product.images?.find((image) => image.isMain)?.url || product.images?.[0]?.url || '',
      price: Number(product.salePrice ?? product.basePrice ?? 0),
    })),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
      hasNextPage: safePage * safeLimit < total,
      hasPrevPage: safePage > 1,
    },
  };
}

module.exports = {
  isLikelyBot,
  isExcludedSession,
  detectDevice,
  trackEvent,
  trackEventSafe,
  linkVisitorToUser,
  getAdminAnalyticsOverview,
  getProductAnalytics,
  getAdminVisitors,
  getAdminTopProducts,
};
