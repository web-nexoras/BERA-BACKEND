'use strict';

const Order = require('../order/order.model');
const Payment = require('../payment/payment.model');
const Product = require('../product/product.model');
const ProductVariant = require('../variant/variant.model');
const User = require('../auth/auth.model');
const { get, set } = require('../../config/redis');
const { calculatePagination, getSkip } = require('../../utils/helpers');
const { StatusCodes } = require('http-status-codes');
const AppError = require('../../utils/AppError');
const { getDhakaDayBounds, getDhakaYear } = require('../../utils/dhakaTime');

const VALID_SALES_FILTER = {
  softDeleted: { $ne: true },
  orderStatus: { $nin: ['cancelled', 'expired', 'returned'] },
  $or: [
    { orderStatus: { $in: ['confirmed', 'processing', 'shipped', 'delivered'] } },
    { paymentStatus: { $in: ['paid', 'overpaid', 'cod_collected'] } },
  ],
};

async function getDashboardStats() {
  const { start: todayStart, end: todayEnd, dateKey } = getDhakaDayBounds();
  const cacheKey = `admin:dashboard_stats:${dateKey}`;
  const cached = await get(cacheKey);
  if (cached) return cached;

  const liveOrderBase = { softDeleted: { $ne: true } };
  const liveProductIds = await Product.find({ isDeleted: false }).distinct('_id');

  const [
    totalOrders, pendingOrders, confirmedOrders, processingOrders,
    shippedOrders, deliveredOrders, cancelledOrders,
    totalCustomers, totalProducts,
    lowStockVariants, outOfStockVariants,
    salesOrders, todayOrders, newCustomersToday,
  ] = await Promise.all([
    Order.countDocuments(liveOrderBase),
    Order.countDocuments({ ...liveOrderBase, orderStatus: 'pending' }),
    Order.countDocuments({ ...liveOrderBase, orderStatus: 'confirmed' }),
    Order.countDocuments({ ...liveOrderBase, orderStatus: 'processing' }),
    Order.countDocuments({ ...liveOrderBase, orderStatus: 'shipped' }),
    Order.countDocuments({ ...liveOrderBase, orderStatus: 'delivered' }),
    Order.countDocuments({ ...liveOrderBase, orderStatus: 'cancelled' }),
    User.countDocuments({ role: 'customer' }),
    Product.countDocuments({ isDeleted: false, status: 'active' }),
    ProductVariant.countDocuments({
      product: { $in: liveProductIds },
      isActive: { $ne: false },
      $expr: { $and: [{ $lte: ['$stock', '$lowStockThreshold'] }, { $gt: ['$stock', 0] }] },
    }),
    ProductVariant.countDocuments({
      product: { $in: liveProductIds },
      isActive: { $ne: false },
      stock: 0,
    }),
    Order.find(VALID_SALES_FILTER)
      .select('pricing items createdAt')
      .lean(),
    Order.countDocuments({ ...liveOrderBase, createdAt: { $gte: todayStart, $lt: todayEnd } }),
    User.countDocuments({ role: 'customer', createdAt: { $gte: todayStart, $lt: todayEnd } }),
  ]);

  // Look up variant cost prices AND product cost prices for accurate Net Profit calculation
  const variantIds = Array.from(
    new Set(
      salesOrders.flatMap((o) =>
        (o.items || []).map((it) => (it.variant ? String(it.variant) : null)).filter(Boolean),
      ),
    ),
  );
  const productIdsInOrders = Array.from(
    new Set(
      salesOrders.flatMap((o) =>
        (o.items || []).map((it) => (it.product ? String(it.product) : null)).filter(Boolean),
      ),
    ),
  );
  const [variantCosts, productCosts] = await Promise.all([
    variantIds.length
      ? ProductVariant.find({ _id: { $in: variantIds } }).select('costPrice').lean()
      : [],
    productIdsInOrders.length
      ? Product.find({ _id: { $in: productIdsInOrders } }).select('costPrice').lean()
      : [],
  ]);
  const variantCostMap = new Map(variantCosts.map((v) => [String(v._id), Number(v.costPrice)]));
  const productCostMap = new Map(productCosts.map((p) => [String(p._id), Number(p.costPrice)]));

  let totalRevenue = 0;
  let revenueToday = 0;
  let totalProductSales = 0;
  let totalCost = 0;
  let totalItemsSold = 0;
  let itemsSoldToday = 0;
  let hasCostPricesConfigured = false;

  for (const order of salesOrders) {
    const orderTotal = Number(order.pricing?.total || 0);
    const orderSubtotal = Number(order.pricing?.subtotal || 0);
    const orderDiscount = Number(order.pricing?.discountAmount || 0);
    const isToday = order.createdAt >= todayStart && order.createdAt < todayEnd;

    totalRevenue += orderTotal;
    totalProductSales += Math.max(0, orderSubtotal - orderDiscount);
    if (isToday) revenueToday += orderTotal;

    for (const item of order.items || []) {
      const qty = Math.max(0, Number(item.quantity || 0));
      totalItemsSold += qty;
      if (isToday) itemsSoldToday += qty;
      const vCost = variantCostMap.get(String(item.variant));
      const pCost = productCostMap.get(String(item.product));
      const unitCost =
        Number.isFinite(vCost) && vCost > 0
          ? vCost
          : Number.isFinite(pCost) && pCost > 0
            ? pCost
            : 0;
      if (unitCost > 0) {
        hasCostPricesConfigured = true;
        totalCost += unitCost * qty;
      }
    }
  }

  const totalProfit = Math.max(0, Math.round((totalProductSales - totalCost) * 100) / 100);

  const stats = {
    totalRevenue: Math.round(totalRevenue * 100) / 100,
    revenueToday: Math.round(revenueToday * 100) / 100,
    totalProfit,
    totalCost: Math.round(totalCost * 100) / 100,
    hasCostPricesConfigured,
    totalItemsSold,
    itemsSoldToday,
    totalOrders,
    ordersToday: todayOrders,
    pendingOrders, confirmedOrders, processingOrders, shippedOrders, deliveredOrders, cancelledOrders,
    totalCustomers, newCustomersToday,
    totalProducts, lowStockVariants, outOfStockVariants,
  };

  await set(cacheKey, stats, 15); // Short 15s cache so dashboard stays live.
  return stats;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

async function getMonthlySalesData(year) {
  // Store launched in Dec 2026 — show 12 months starting from Dec 2026 forward
  // (or from Jan of the requested year if an explicit future year > 2026 is passed).
  const currentYear = getDhakaYear();
  const useLaunchWindow = !year || Number(year) <= 2026;
  const startYear = useLaunchWindow ? 2026 : Number(year) || currentYear;
  const startMonthIndex = useLaunchWindow ? 11 : 0; // 11 = December (0-based)

  const start = new Date(Date.UTC(startYear, startMonthIndex, 1) - 6 * 60 * 60 * 1000);
  const end = new Date(Date.UTC(startYear, startMonthIndex + 12, 1) - 6 * 60 * 60 * 1000);

  const orders = await Order.find({
    ...VALID_SALES_FILTER,
    createdAt: { $gte: start, $lt: end },
  })
    .select('pricing items createdAt')
    .lean();

  const variantIds = Array.from(
    new Set(
      orders.flatMap((o) =>
        (o.items || []).map((it) => (it.variant ? String(it.variant) : null)).filter(Boolean),
      ),
    ),
  );
  const productIds = Array.from(
    new Set(
      orders.flatMap((o) =>
        (o.items || []).map((it) => (it.product ? String(it.product) : null)).filter(Boolean),
      ),
    ),
  );
  const [variantCosts, productCosts] = await Promise.all([
    variantIds.length
      ? ProductVariant.find({ _id: { $in: variantIds } }).select('costPrice').lean()
      : [],
    productIds.length
      ? Product.find({ _id: { $in: productIds } }).select('costPrice').lean()
      : [],
  ]);
  const variantCostMap = new Map(variantCosts.map((v) => [String(v._id), Number(v.costPrice)]));
  const productCostMap = new Map(productCosts.map((p) => [String(p._id), Number(p.costPrice)]));

  const bucketByKey = new Map();
  const months = Array.from({ length: 12 }, (_, offset) => {
    const d = new Date(Date.UTC(startYear, startMonthIndex + offset, 1));
    const y = d.getUTCFullYear();
    const mIdx = d.getUTCMonth();
    const key = `${y}-${mIdx}`;
    const entry = {
      month: `${SHORT_MONTHS[mIdx]} '${String(y).slice(-2)}`,
      monthNumber: mIdx + 1,
      year: y,
      revenue: 0,
      profit: 0,
      orders: 0,
    };
    bucketByKey.set(key, entry);
    return entry;
  });

  for (const order of orders) {
    // Convert UTC date to Asia/Dhaka (UTC+6) year & month
    const dhakaDate = new Date(new Date(order.createdAt).getTime() + 6 * 60 * 60 * 1000);
    const key = `${dhakaDate.getUTCFullYear()}-${dhakaDate.getUTCMonth()}`;
    const bucket = bucketByKey.get(key);
    if (!bucket) continue;

    const orderTotal = Number(order.pricing?.total || 0);
    const orderProductSales = Math.max(
      0,
      Number(order.pricing?.subtotal || 0) - Number(order.pricing?.discountAmount || 0),
    );
    let orderCost = 0;
    for (const item of order.items || []) {
      const qty = Math.max(0, Number(item.quantity || 0));
      const vCost = variantCostMap.get(String(item.variant));
      const pCost = productCostMap.get(String(item.product));
      const unitCost =
        Number.isFinite(vCost) && vCost > 0
          ? vCost
          : Number.isFinite(pCost) && pCost > 0
            ? pCost
            : 0;
      orderCost += unitCost * qty;
    }

    bucket.revenue = Math.round((bucket.revenue + orderTotal) * 100) / 100;
    bucket.profit = Math.round((bucket.profit + Math.max(0, orderProductSales - orderCost)) * 100) / 100;
    bucket.orders += 1;
  }

  return months;
}

async function getRecentOrders(limit = 10) {
  return Order.find()
    .populate('user', 'name email')
    .sort({ createdAt: -1 })
    .limit(limit)
    .select('orderNumber user pricing.total orderStatus paymentMethod createdAt')
    .lean();
}

async function getBestSellingProducts(limit = 10) {
  return Product.find({ isDeleted: false })
    .sort({ totalSold: -1 })
    .limit(limit)
    .select('name images totalSold basePrice averageRating')
    .lean();
}

async function getSalesReport(startDate, endDate) {
  const match = { status: 'completed' };
  if (startDate || endDate) {
    match.createdAt = {};
    if (startDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) match.createdAt.$gte = getDhakaDayBounds(startDate).start;
      else match.createdAt.$gte = new Date(startDate);
    }
    if (endDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) match.createdAt.$lt = getDhakaDayBounds(endDate).end;
      else match.createdAt.$lte = new Date(endDate);
    }
  } else {
    const { start, end } = getDhakaDayBounds();
    match.createdAt = { $gte: start, $lt: end };
  }

  const [revenue, orderStats] = await Promise.all([
    Payment.aggregate([
      { $match: match },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Dhaka' } }, revenue: { $sum: '$amount' }, count: { $sum: 1 } } },
      { $sort: { '_id': 1 } },
    ]),
    Order.aggregate([
      { $match: { createdAt: match.createdAt || { $exists: true }, orderStatus: { $ne: 'cancelled' } } },
      { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
    ]),
  ]);

  return { dailyRevenue: revenue, ordersByStatus: orderStats };
}

async function getDailyReportStats(reportDate = getDhakaDayBounds().dateKey) {
  const { start, end } = getDhakaDayBounds(reportDate);
  const [ordersToday, revenueResult, newCustomersToday, deliveredOrders, cancelledOrders] = await Promise.all([
    Order.countDocuments({ createdAt: { $gte: start, $lt: end } }),
    Payment.aggregate([
      { $match: { status: 'completed', createdAt: { $gte: start, $lt: end } } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]),
    User.countDocuments({ role: 'customer', createdAt: { $gte: start, $lt: end } }),
    Order.countDocuments({ 'shipping.deliveredAt': { $gte: start, $lt: end } }),
    Order.countDocuments({ statusHistory: { $elemMatch: { status: 'cancelled', updatedAt: { $gte: start, $lt: end } } } }),
  ]);
  return {
    reportDate,
    ordersToday,
    revenueToday: revenueResult[0]?.total || 0,
    newCustomersToday,
    deliveredOrders,
    cancelledOrders,
  };
}

async function getInventoryReport() {
  const liveProductIds = await Product.find({ isDeleted: false }).distinct('_id');
  return ProductVariant.find({ product: { $in: liveProductIds }, isActive: { $ne: false } })
    .populate('product', 'name sku')
    .select('sku size color stock lowStockThreshold price product')
    .lean();
}

async function getCustomers(query = {}) {
  const page = parseInt(query.page) || 1;
  const limit = Math.min(parseInt(query.limit) || 20, 100);
  const skip = getSkip(page, limit);

  const filter = { role: 'customer' };
  if (query.search) filter.$or = [{ name: { $regex: query.search, $options: 'i' } }, { email: { $regex: query.search, $options: 'i' } }];
  if (query.isBlocked !== undefined) {
    filter.isBlocked = query.isBlocked === true || query.isBlocked === 'true';
  }

  const [customers, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ]);

  return { customers, pagination: calculatePagination(page, limit, total) };
}

async function getCustomerById(id) {
  const customer = await User.findOne({ _id: id, role: 'customer' }).lean();
  if (!customer) throw new AppError('Customer not found', StatusCodes.NOT_FOUND);
  const orders = await Order.find({ user: id }).sort({ createdAt: -1 }).limit(10).select('orderNumber pricing.total orderStatus createdAt').lean();
  const totalSpent = await Payment.aggregate([{ $match: { user: customer._id, status: 'completed' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]);
  return { customer, recentOrders: orders, totalSpent: totalSpent[0]?.total || 0 };
}

async function blockCustomer(id, adminId) {
  if (String(id) === String(adminId)) {
    throw new AppError('You cannot block your own admin account.', StatusCodes.FORBIDDEN);
  }
  const user = await User.findOneAndUpdate(
    { _id: id, role: 'customer' },
    { $set: { isBlocked: true, refreshTokens: [] } },
    { returnDocument: 'after' },
  );
  if (!user) throw new AppError('Customer not found', StatusCodes.NOT_FOUND);
  return user;
}

async function unblockCustomer(id) {
  const user = await User.findOneAndUpdate(
    { _id: id, role: 'customer' },
    { isBlocked: false },
    { returnDocument: 'after' },
  );
  if (!user) throw new AppError('Customer not found', StatusCodes.NOT_FOUND);
  return user;
}

module.exports = {
  getDashboardStats, getMonthlySalesData, getRecentOrders, getBestSellingProducts,
  getSalesReport, getDailyReportStats, getInventoryReport, getCustomers, getCustomerById, blockCustomer, unblockCustomer,
};
