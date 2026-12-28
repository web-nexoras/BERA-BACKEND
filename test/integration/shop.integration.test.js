'use strict';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1/test';
process.env.JWT_ACCESS_SECRET = 'integration-test-access-secret-0123456789';
process.env.JWT_REFRESH_SECRET = 'integration-test-refresh-secret-0123456789';
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-key';
process.env.CLOUDINARY_API_SECRET = 'test-secret';
process.env.EMAIL_PROVIDER = 'smtp';
process.env.BREVO_API_KEY = '';
process.env.SMTP_USER = 'sender@gmail.com';
process.env.SMTP_PASS = 'test-app-password';
process.env.SSLCOMMERZ_STORE_ID = 'test-store';
process.env.SSLCOMMERZ_STORE_PASS = 'test-store-pass';
process.env.SSLCOMMERZ_IS_LIVE = 'false';
process.env.SWAGGER_ENABLED = 'false';
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.REDIS_URL = '';
process.env.REDIS_HOST = '127.0.0.1';
process.env.REDIS_PORT = '1';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Writable } = require('node:stream');
const { before, beforeEach, after, test } = require('node:test');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const axios = require('axios');
const nodemailer = require('nodemailer');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const cloudinaryConfig = require('../../src/config/cloudinary');

const uploadedImages = [];
cloudinaryConfig.cloudinary.uploader.upload_stream = (options, cb) => {
  const chunks = [];
  return new Writable({
    write(chunk, _enc, next) {
      chunks.push(chunk);
      next();
    },
    final(next) {
      const id = `${options.folder || 'uploads'}/${options.public_id || `mock-${uploadedImages.length + 1}`}`;
      uploadedImages.push({ id, buffer: Buffer.concat(chunks) });
      cb(null, {
        secure_url: `https://res.cloudinary.com/test-cloud/image/upload/${id}.png`,
        public_id: id,
      });
      next();
    },
  });
};
cloudinaryConfig.cloudinary.uploader.destroy = async () => ({ result: 'ok' });

const sentEmails = [];
let shouldFailEmailSend = false;
nodemailer.createTransport = () => ({
  verify: async () => true,
  sendMail: async (mail) => {
    if (shouldFailEmailSend) throw new Error('Simulated SMTP outage');
    sentEmails.push(mail);
    return { messageId: `mock-${sentEmails.length}` };
  },
});

const env = require('../../src/config/env');
const app = require('../../src/app');
const User = require('../../src/modules/auth/auth.model');
const Category = require('../../src/modules/category/category.model');
const Product = require('../../src/modules/product/product.model');
const ProductVariant = require('../../src/modules/variant/variant.model');
const Cart = require('../../src/modules/cart/cart.model');
const Order = require('../../src/modules/order/order.model');
const Payment = require('../../src/modules/payment/payment.model');
const Coupon = require('../../src/modules/coupon/coupon.model');
const Wishlist = require('../../src/modules/wishlist/wishlist.model');
const InventoryLog = require('../../src/modules/inventory/inventory.model');
const Settings = require('../../src/modules/admin/settings.model');
const settingsService = require('../../src/modules/admin/settings.service');
const paymentService = require('../../src/modules/payment/payment.service');
const { runOrderCleanup } = require('../../src/jobs/orderCleanup.job');
const redis = require('../../src/config/redis');

let replSet;
let originalAxiosPost;
let originalAxiosGet;
let validationPayload;
let googleOAuthMock = null;
let fixtureCounter = 0;

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri(), { dbName: 'bera-integration' });
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  originalAxiosPost = axios.post;
  originalAxiosGet = axios.get;
  axios.post = async (url) => {
    if (url.includes('/gwprocess/')) return { data: { status: 'SUCCESS', GatewayPageURL: 'https://gateway.test/session', sessionkey: 'session-key' } };
    if (url.includes('api.brevo.com')) return { data: { messageId: 'email-mocked' } };
    if (url.includes('oauth2.googleapis.com/token')) {
      return { data: { access_token: googleOAuthMock?.accessToken || 'google-access-token' } };
    }
    throw new Error(`Unexpected axios POST ${url}`);
  };
  axios.get = async (url) => {
    if (typeof url === 'string' && url.includes('googleapis.com/oauth2/v3/userinfo')) {
      return { data: googleOAuthMock?.profile || {} };
    }
    return { data: validationPayload };
  };
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}), Category.deleteMany({}), Product.deleteMany({}), ProductVariant.deleteMany({}),
    Cart.deleteMany({}), Order.deleteMany({}), Payment.deleteMany({}), Coupon.deleteMany({}),
    Wishlist.deleteMany({}), InventoryLog.deleteMany({}), Settings.deleteMany({}),
    mongoose.connection.collection('pendingpaymentchanges').deleteMany({}),
    mongoose.connection.collection('counters').deleteMany({}),
  ]);
  settingsService.invalidateSettingsCache();
  validationPayload = null;
  googleOAuthMock = null;
  sentEmails.length = 0;
  shouldFailEmailSend = false;
});

after(async () => {
  axios.post = originalAxiosPost;
  axios.get = originalAxiosGet;
  if (redis.redisClient) redis.redisClient.disconnect();
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

async function makeUser(role = 'customer') {
  const suffix = ++fixtureCounter;
  const isAdmin = role !== 'customer';
  const adminPermissions = role === 'owner'
    ? { canAccessAdvancedAdmin: true, canManagePaymentSettings: true, canPermanentlyDeleteOrders: true }
    : role === 'staff'
      ? { canAccessAdvancedAdmin: false, canManagePaymentSettings: false, canPermanentlyDeleteOrders: false }
      : undefined;
  return User.create({ name: `Test User ${suffix}`, email: `integration-${suffix}@example.test`, password: 'Password123!', role: isAdmin ? 'admin' : 'customer', adminPermissions, isEmailVerified: true });
}
function bearer(user) {
  return `Bearer ${jwt.sign({ id: String(user._id), role: user.role }, env.JWT_ACCESS_SECRET)}`;
}
async function makeCatalog({ price = 100, stock = 20 } = {}) {
  const suffix = ++fixtureCounter;
  const category = await Category.create({ name: `Category ${suffix}` });
  const product = await Product.create({ name: `Active Product ${suffix}`, sku: `PRODUCT-${suffix}`, description: 'Integration fixture product description', category: category._id, basePrice: price, status: 'active', isActive: true });
  const variant = await ProductVariant.create({ product: product._id, sku: `VARIANT-${suffix}`, price, regularPrice: price, stock, isActive: true });
  return { category, product, variant };
}
async function putCart({ user = null, sessionId = null, product, variant, quantity = 1 }) {
  const owner = user ? { user: user._id } : { user: null, sessionId };
  return Cart.findOneAndUpdate(
    owner,
    { $set: { items: [{ product: product._id, variant: variant._id, quantity, price: variant.price, name: product.name }] }, $setOnInsert: { user: user?._id || null, sessionId: user ? null : sessionId } },
    { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true },
  );
}
function checkoutBody(paymentMethod, email = 'buyer@example.test') {
  return { paymentMethod, shippingAddress: { recipientName: 'Integration Buyer', phone: '+8801712345678', email, addressLine1: '12 Integration Road', city: 'Dhaka', district: 'Dhaka', division: 'Dhaka', postalCode: '1207' } };
}
async function checkoutAs(user, paymentMethod = 'cod', email) {
  return request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(user)).send(checkoutBody(paymentMethod, email));
}
function signedIpn({ tranId, valId, amount }) {
  const data = { tran_id: tranId, val_id: valId, status: 'VALID', amount: Number(amount).toFixed(2), currency_type: 'BDT' };
  data.verify_key = 'tran_id,val_id,status,amount,currency_type';
  const fields = data.verify_key.split(',').map((key) => `${key}=${data[key] ?? ''}`);
  fields.push(`store_passwd=${crypto.createHash('md5').update(env.SSLCOMMERZ_STORE_PASS).digest('hex')}`);
  data.verify_sign = crypto.createHash('md5').update(fields.join('&')).digest('hex');
  return data;
}

async function enableSslcommerzInSettings() {
  await Settings.findOneAndUpdate({}, { $set: { sslcommerzEnabled: true } }, { upsert: true });
  settingsService.invalidateSettingsCache();
}

test.skip('legacy SSLCommerz checkout is disabled while COD-only checkout is active', async () => {
  const prevSsl = env.PAYMENT_SSLCOMMERZ_ENABLED;
  env.PAYMENT_SSLCOMMERZ_ENABLED = true;
  await enableSslcommerzInSettings();
  try {
    const user = await makeUser();
    const { product, variant } = await makeCatalog({ price: 100, stock: 10 });
    await putCart({ user, product, variant, quantity: 2 });
    const cod = await checkoutAs(user, 'cod');
    assert.equal(cod.status, 201, JSON.stringify(cod.body));
    assert.equal(cod.body.data.order.paymentMethod, 'cod');
    assert.equal(cod.body.data.order.orderStatus, 'pending');
    assert.equal(cod.body.data.order.paymentStatus, 'cod_pending');
    assert.match(cod.body.data.order.orderNumber, /^BERA-\d{6}-\d{4,}$/);
    assert.equal(cod.body.data.payment.gateway, null);
    assert.equal((await ProductVariant.findById(variant._id)).stock, 8);

    await putCart({ user, product, variant });
    const online = await checkoutAs(user, 'sslcommerz');
    assert.equal(online.status, 201, JSON.stringify(online.body));
    assert.equal(online.body.data.order.paymentMethod, 'sslcommerz');
    assert.equal(online.body.data.order.orderStatus, 'awaiting_payment');
    assert.equal(online.body.data.paymentUrl, 'https://gateway.test/session');
    assert.match(online.body.data.payment.transactionId, /^NF-/);
    assert.equal((await ProductVariant.findById(variant._id)).stock, 7);
  } finally {
    env.PAYMENT_SSLCOMMERZ_ENABLED = prevSsl;
  }
});

test.skip('legacy SSLCommerz callback rejects a val_id replay against another transaction', async () => {
  const prevSsl = env.PAYMENT_SSLCOMMERZ_ENABLED;
  env.PAYMENT_SSLCOMMERZ_ENABLED = true;
  await enableSslcommerzInSettings();
  try {
    const user = await makeUser();
    const user2 = await makeUser();
    const { product, variant } = await makeCatalog({ price: 50, stock: 10 });
    await putCart({ user, product, variant });
    const firstResponse = await checkoutAs(user, 'sslcommerz');
    assert.equal(firstResponse.status, 201, JSON.stringify(firstResponse.body));
    const firstPayment = await Payment.findOne({ order: firstResponse.body.data.order._id });
    await putCart({ user: user2, product, variant });
    const secondResponse = await checkoutAs(user2, 'sslcommerz');
    assert.equal(secondResponse.status, 201, JSON.stringify(secondResponse.body));
    const secondPayment = await Payment.findOne({ order: secondResponse.body.data.order._id });

    validationPayload = { status: 'VALID', tran_id: firstPayment.transactionId, amount: firstPayment.amount.toFixed(2), currency_type: 'BDT' };
    const first = await paymentService.verifySSLCommerzPayment(signedIpn({ tranId: firstPayment.transactionId, valId: 'REPLAY-VAL-1', amount: firstPayment.amount }));
    assert.equal(first.ok, true);
    validationPayload = { status: 'VALID', tran_id: secondPayment.transactionId, amount: secondPayment.amount.toFixed(2), currency_type: 'BDT' };
    const second = await paymentService.verifySSLCommerzPayment(signedIpn({ tranId: secondPayment.transactionId, valId: 'REPLAY-VAL-1', amount: secondPayment.amount }));
    assert.equal(second.ok, false);
    assert.equal(second.reason, 'val_id_already_used');
    assert.equal((await Payment.findById(secondPayment._id)).status, 'pending');
    assert.equal((await Order.findById(secondResponse.body.data.order._id)).paymentStatus, 'unpaid');
  } finally {
    env.PAYMENT_SSLCOMMERZ_ENABLED = prevSsl;
  }
});

test.skip('legacy SSLCommerz payment cleanup releases reserved stock', async () => {
  const prevSsl = env.PAYMENT_SSLCOMMERZ_ENABLED;
  env.PAYMENT_SSLCOMMERZ_ENABLED = true;
  await enableSslcommerzInSettings();
  try {
    const user = await makeUser();
    const { product, variant } = await makeCatalog({ price: 80, stock: 5 });
    await putCart({ user, product, variant, quantity: 2 });
    const response = await checkoutAs(user, 'sslcommerz');
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const orderId = response.body.data.order._id;
    const payment = await Payment.findOne({ order: orderId });
    assert.equal((await ProductVariant.findById(variant._id)).stock, 3);
    const failResult = await paymentService.handleSSLCommerzFail({ tran_id: payment.transactionId });
    assert.equal(failResult.ok, false);
    await Order.collection.updateOne({ _id: new mongoose.Types.ObjectId(orderId) }, { $set: { createdAt: new Date(Date.now() - 60 * 60 * 1000) } });
    const expiredOrder = await Order.findOne({ _id: orderId, orderStatus: { $in: ['awaiting_payment', 'pending'] }, paymentMethod: 'sslcommerz', paymentStatus: { $in: ['unpaid', 'pending', 'failed'] }, createdAt: { $lt: new Date(Date.now() - env.UNPAID_ORDER_CANCEL_MINUTES * 60 * 1000) } });
    assert.ok(expiredOrder, `Expected failed order to match cleanup filter: ${JSON.stringify(await Order.findById(orderId).lean())}`);
    await runOrderCleanup();
    assert.equal((await ProductVariant.findById(variant._id)).stock, 5);
    assert.equal((await Order.findById(orderId)).orderStatus, 'cancelled');
    assert.equal((await Payment.findById(payment._id)).status, 'failed');
    assert.equal(await InventoryLog.countDocuments({ reference: failResult.order.orderNumber, type: 'return', quantity: 2 }), 1);
  } finally {
    env.PAYMENT_SSLCOMMERZ_ENABLED = prevSsl;
  }
});

test('coupon per-user usage limit prevents a repeated checkout', async () => {
  const user = await makeUser();
  const { product, variant } = await makeCatalog({ price: 100, stock: 10 });
  const coupon = await Coupon.create({ code: 'ONE-USE-PER-USER', type: 'percentage', value: 10, expiresAt: new Date(Date.now() + 86_400_000), usageLimit: 5 });
  await putCart({ user, product, variant });
  const first = await request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(user)).send({ ...checkoutBody('cod'), couponCode: coupon.code });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const used = await Coupon.findById(coupon._id);
  assert.equal(used.usedCount, 1);
  assert.equal(String(used.usedBy[0]), String(user._id));
  await putCart({ user, product, variant });
  const second = await request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(user)).send({ ...checkoutBody('cod'), couponCode: coupon.code });
  assert.equal(second.status, 400);
  assert.match(second.body.message, /already used/i);
  assert.equal((await Coupon.findById(coupon._id)).usedCount, 1);
});

test('guest order tracking verifies phone and returns only the minimal payload', async () => {
  const { product, variant } = await makeCatalog({ price: 75, stock: 4 });
  const sessionId = crypto.randomUUID();
  await putCart({ sessionId, product, variant });
  const checkout = await request(app).post('/api/v1/orders/checkout').set('X-Session-Id', sessionId).send(checkoutBody('cod', 'guest@example.test'));
  assert.equal(checkout.status, 201, JSON.stringify(checkout.body));
  const order = checkout.body.data.order;
  const wrong = await request(app).get('/api/v1/orders/track').query({ orderNumber: order.orderNumber, phone: '01700000000' });
  assert.equal(wrong.status, 404);
  assert.equal(wrong.body.message, 'Order not found');
  const tracked = await request(app).get('/api/v1/orders/track').query({ orderNumber: order.orderNumber, phone: '+8801712345678' });
  assert.equal(tracked.status, 200, JSON.stringify(tracked.body));
  assert.equal(tracked.body.data.status, 'pending');
  assert.equal(tracked.body.data.phone, '017****5678');
  assert.ok(Array.isArray(tracked.body.data.items));
  assert.equal(Object.hasOwn(tracked.body.data, 'shippingAddress'), false);
});

test('inventory endpoint applies type directions and explicit adjustment directions', async () => {
  const admin = await makeUser('admin');
  const { variant } = await makeCatalog({ stock: 10 });
  const adjust = (body) => request(app).post('/api/v1/inventory/adjust').set('Authorization', bearer(admin)).send({ variantId: String(variant._id), ...body });
  const purchase = await adjust({ type: 'purchase', quantity: 3 });
  assert.equal(purchase.status, 200, JSON.stringify(purchase.body));
  assert.equal(purchase.body.data.stock, 13);
  const sale = await adjust({ type: 'sale', quantity: 2 });
  assert.equal(sale.status, 200, JSON.stringify(sale.body));
  assert.equal(sale.body.data.stock, 11);
  const increase = await adjust({ type: 'adjustment', direction: 'increase', quantity: 4 });
  assert.equal(increase.status, 200, JSON.stringify(increase.body));
  assert.equal(increase.body.data.stock, 15);
  const decrease = await adjust({ type: 'adjustment', direction: 'decrease', quantity: 5 });
  assert.equal(decrease.status, 200, JSON.stringify(decrease.body));
  assert.equal(decrease.body.data.stock, 10);
  const insufficient = await adjust({ type: 'damaged', quantity: 11 });
  assert.equal(insufficient.status, 409);
  assert.equal((await ProductVariant.findById(variant._id)).stock, 10);
  const movements = await InventoryLog.find({ variant: variant._id }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(movements.map((movement) => movement.quantity), [3, -2, 4, -5]);
});

test('wishlist move-to-cart moves item only after successful cart addition', async () => {
  const user = await makeUser();
  const { product, variant } = await makeCatalog({ stock: 6 });
  const auth = { Authorization: bearer(user) };
  const added = await request(app).post('/api/v1/wishlist/items').set(auth).send({ productId: String(product._id) });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const moved = await request(app).post(`/api/v1/wishlist/items/${product._id}/move-to-cart`).set(auth).send({ variantId: String(variant._id), quantity: 2 });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const cart = await Cart.findOne({ user: user._id });
  assert.equal(cart.items.length, 1);
  assert.equal(cart.items[0].quantity, 2);
  const wishlist = await Wishlist.findOne({ user: user._id });
  assert.equal(wishlist.items.length, 0);
});

test('signup sends 6-digit OTP email, verifies OTP, and rolls back if email delivery fails', async () => {
  shouldFailEmailSend = true;
  const failedSignup = await request(app).post('/api/v1/auth/register').send({
    name: 'Test Customer',
    email: 'otp-customer@example.test',
    password: 'Password@123',
    phone: '01712345678',
  });
  assert.equal(failedSignup.status, 502);
  assert.equal(await User.findOne({ email: 'otp-customer@example.test' }), null);

  shouldFailEmailSend = false;
  const signup = await request(app).post('/api/v1/auth/register').send({
    name: 'Test Customer',
    email: 'otp-customer@example.test',
    password: 'Password@123',
    phone: '01712345678',
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));
  assert.equal(sentEmails.length, 1);

  const otpMatch = sentEmails[0].text.match(/\b(\d{6})\b/);
  assert.ok(otpMatch, `Expected 6-digit OTP in email text: ${sentEmails[0].text}`);

  const verified = await request(app).post('/api/v1/auth/verify-otp').send({
    email: 'otp-customer@example.test',
    otp: otpMatch[1],
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal(verified.body.data.user.isEmailVerified, true);
});

test('admin order invoice and shipping zone validation work properly', async () => {
  const admin = await makeUser('admin');
  const customer = await makeUser('customer');
  const { product, variant } = await makeCatalog({ price: 250, stock: 5 });
  await putCart({ user: customer, product, variant, quantity: 2 });

  const checkout = await request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(customer)).send(checkoutBody('cod'));
  assert.equal(checkout.status, 201, JSON.stringify(checkout.body));
  const orderId = checkout.body.data.order._id;

  const invoice = await request(app).get(`/api/v1/orders/admin/${orderId}/invoice`).set('Authorization', bearer(admin));
  assert.equal(invoice.status, 200, JSON.stringify(invoice.body));
  assert.equal(invoice.body.data.order.orderNumber, checkout.body.data.order.orderNumber);

  const invalidZone = await request(app).post('/api/v1/shipping/zones').set('Authorization', bearer(admin)).send({ name: 'A' });
  assert.equal(invalidZone.status, 400);
  assert.equal(invalidZone.body.message, 'Validation failed');
});

test('disposable email signup is blocked, unverified login is blocked, and product/category slug lookups succeed', async () => {
  const disposableSignup = await request(app).post('/api/v1/auth/register').send({
    name: 'Fake Buyer',
    email: 'fakebuyer@mailinator.com',
    password: 'Password@123',
    phone: '01712345678',
  });
  assert.equal(disposableSignup.status, 400);

  const signup = await request(app).post('/api/v1/auth/register').send({
    name: 'Verified Buyer',
    email: 'verified-buyer@example.test',
    password: 'Password@123',
    phone: '01712345678',
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));

  const unverifiedLogin = await request(app).post('/api/v1/auth/login').send({
    email: 'verified-buyer@example.test',
    password: 'Password@123',
  });
  assert.equal(unverifiedLogin.status, 403);

  const otpMatch = sentEmails[0].text.match(/\b(\d{6})\b/);
  const verified = await request(app).post('/api/v1/auth/verify-otp').send({
    email: 'verified-buyer@example.test',
    otp: otpMatch[1],
  });
  assert.equal(verified.status, 200);

  const verifiedLogin = await request(app).post('/api/v1/auth/login').send({
    email: 'verified-buyer@example.test',
    password: 'Password@123',
  });
  assert.equal(verifiedLogin.status, 200);

  const { category, product } = await makeCatalog();
  const byProductSlug = await request(app).get(`/api/v1/products/${product.slug}`);
  assert.equal(byProductSlug.status, 200, JSON.stringify(byProductSlug.body));
  assert.equal(byProductSlug.body.data._id, String(product._id));

  const byCategorySlug = await request(app).get(`/api/v1/categories/${category.slug}`);
  assert.equal(byCategorySlug.status, 200, JSON.stringify(byCategorySlug.body));
  assert.equal(byCategorySlug.body.data._id, String(category._id));
});

test('Google OAuth provider status, authorization redirect, callback, token exchange, and passwordless guard', async () => {
  const prevClientId = env.GOOGLE_CLIENT_ID;
  const prevClientSecret = env.GOOGLE_CLIENT_SECRET;
  const prevCallbackUrl = env.GOOGLE_CALLBACK_URL;

  try {
    env.GOOGLE_CLIENT_ID = '';
    env.GOOGLE_CLIENT_SECRET = '';

    const disabledProviders = await request(app).get('/api/v1/auth/oauth/providers');
    assert.equal(disabledProviders.status, 200);
    assert.equal(disabledProviders.body.data.google, false);

    const unconfiguredRedirect = await request(app).get('/api/v1/auth/google');
    assert.equal(unconfiguredRedirect.status, 302);
    assert.match(unconfiguredRedirect.headers.location, /\/sign-in\?oauth_error=google_not_configured$/);

    env.GOOGLE_CLIENT_ID = 'google-test-client-id';
    env.GOOGLE_CLIENT_SECRET = 'google-test-client-secret';
    env.GOOGLE_CALLBACK_URL = 'http://localhost:5000/api/v1/auth/google/callback';

    const enabledProviders = await request(app).get('/api/v1/auth/oauth/providers');
    assert.equal(enabledProviders.status, 200);
    assert.equal(enabledProviders.body.data.google, true);

    const healthRes = await request(app).get('/api/v1/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.service, 'bera-fashion-api');

    const corsAllowedRes = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:3001');
    assert.equal(corsAllowedRes.status, 200);

    const authRedirect = await request(app).get('/api/v1/auth/google?next=/checkout&origin=http://localhost:3001');
    assert.equal(authRedirect.status, 302);
    const googleUrl = new URL(authRedirect.headers.location);
    assert.equal(googleUrl.origin, 'https://accounts.google.com');
    const state = googleUrl.searchParams.get('state');
    assert.ok(state);

    googleOAuthMock = {
      accessToken: 'mock-google-token',
      profile: {
        sub: 'google-sub-12345',
        email: 'oauth-shopper@example.test',
        email_verified: true,
        name: 'OAuth Shopper',
        picture: 'https://lh3.googleusercontent.com/a/default-user',
      },
    };

    const callbackRes = await request(app)
      .get('/api/v1/auth/google/callback')
      .query({ code: 'auth-code-123', state });
    assert.equal(callbackRes.status, 302);

    const frontendCallback = new URL(callbackRes.headers.location);
    assert.equal(frontendCallback.origin, 'http://localhost:3001');
    assert.equal(frontendCallback.pathname, '/api/auth/google/callback');
    assert.equal(frontendCallback.searchParams.get('next'), '/checkout');
    const exchangeCode = frontendCallback.searchParams.get('code');
    assert.ok(exchangeCode);

    const exchangeRes = await request(app)
      .post('/api/v1/auth/oauth/exchange')
      .send({ code: exchangeCode });
    assert.equal(exchangeRes.status, 200, JSON.stringify(exchangeRes.body));
    assert.equal(exchangeRes.body.data.user.email, 'oauth-shopper@example.test');
    assert.equal(exchangeRes.body.data.user.authProvider, 'google');
    assert.equal(exchangeRes.body.data.user.isEmailVerified, true);
    assert.ok(exchangeRes.body.data.accessToken);
    assert.ok(exchangeRes.body.data.refreshToken);

    const changePwRes = await request(app)
      .put('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${exchangeRes.body.data.accessToken}`)
      .send({
        currentPassword: 'Password@123',
        newPassword: 'NewPassword@123',
        confirmPassword: 'NewPassword@123',
      });
    assert.equal(changePwRes.status, 400);
    assert.match(changePwRes.body.message, /Google sign-in/i);
  } finally {
    env.GOOGLE_CLIENT_ID = prevClientId;
    env.GOOGLE_CLIENT_SECRET = prevClientSecret;
    env.GOOGLE_CALLBACK_URL = prevCallbackUrl;
  }
});

test.skip('legacy SSLCommerz retry initiation and POST/GET callbacks preserve frontend origin and orderId', async () => {
  const prevSsl = env.PAYMENT_SSLCOMMERZ_ENABLED;
  env.PAYMENT_SSLCOMMERZ_ENABLED = true;
  await enableSslcommerzInSettings();
  const user = await makeUser();
  const { product, variant } = await makeCatalog({ price: 250, stock: 8 });
  await putCart({ user, product, variant, quantity: 2 });

  const prevPost = axios.post;
  axios.post = async (url) => {
    if (url.includes('/gwprocess/')) {
      return { data: { status: 'FAILED', failedreason: 'Gateway maintenance' } };
    }
    return prevPost(url);
  };

  try {
    const failedCheckout = await request(app)
      .post('/api/v1/orders/checkout')
      .set('Authorization', bearer(user))
      .set('X-Frontend-Origin', 'http://localhost:3001')
      .send(checkoutBody('sslcommerz'));
    assert.equal(failedCheckout.status, 201, JSON.stringify(failedCheckout.body));
    assert.equal(failedCheckout.body.data.paymentInitFailed, true);
    assert.match(failedCheckout.body.data.paymentInitError, /Gateway maintenance/i);
    assert.equal(failedCheckout.body.data.paymentUrl, null);

    axios.post = prevPost;
    const orderId = failedCheckout.body.data.order._id;

    const retryInit = await request(app)
      .post('/api/v1/payments/initiate')
      .set('Authorization', bearer(user))
      .set('X-Frontend-Origin', 'http://localhost:3001')
      .send({ orderId });
    assert.equal(retryInit.status, 200, JSON.stringify(retryInit.body));
    assert.equal(retryInit.body.data.gatewayUrl, 'https://gateway.test/session');
    const firstTranId = retryInit.body.data.tranId;

    const failCallback = await request(app)
      .post('/api/v1/payments/sslcommerz/fail')
      .type('form')
      .send({ tran_id: firstTranId, status: 'FAILED' });
    assert.equal(failCallback.status, 302);
    const failRedirect = new URL(failCallback.headers.location);
    assert.equal(failRedirect.origin, 'http://localhost:3001');
    assert.equal(failRedirect.pathname, '/order/failed');
    assert.equal(failRedirect.searchParams.get('orderId'), String(orderId));

    // Retry failed payment.
    const secondRetry = await request(app)
      .post('/api/v1/payments/initiate')
      .set('Authorization', bearer(user))
      .set('X-Frontend-Origin', 'http://localhost:3001')
      .send({ orderId });
    assert.equal(secondRetry.status, 200, JSON.stringify(secondRetry.body));
    const retryTranId = secondRetry.body.data.tranId;
    const payment = await Payment.findOne({ order: orderId });

    validationPayload = {
      status: 'VALID',
      tran_id: retryTranId,
      amount: Number(payment.amount).toFixed(2),
      currency_type: 'BDT',
    };
    const successCallback = await request(app)
      .get('/api/v1/payments/sslcommerz/success')
      .query({ tran_id: retryTranId, val_id: 'VAL-RETRY-SUCCESS', status: 'VALID' });
    assert.equal(successCallback.status, 302);
    const successRedirect = new URL(successCallback.headers.location);
    assert.equal(successRedirect.origin, 'http://localhost:3001');
    assert.equal(successRedirect.pathname, '/order/success');
    assert.equal(successRedirect.searchParams.get('orderId'), String(orderId));

    const updatedOrder = await Order.findById(orderId);
    assert.equal(updatedOrder.paymentStatus, 'paid');
    assert.equal(updatedOrder.orderStatus, 'confirmed');
  } finally {
    axios.post = prevPost;
    env.PAYMENT_SSLCOMMERZ_ENABLED = prevSsl;
  }
});

test.skip('legacy SSLCommerz IPN verifies signatures and stores only masked data', async () => {
  const prevSsl = env.PAYMENT_SSLCOMMERZ_ENABLED;
  env.PAYMENT_SSLCOMMERZ_ENABLED = true;
  await enableSslcommerzInSettings();
  try {
    const user = await makeUser();
  const { product, variant } = await makeCatalog({ price: 500, stock: 10 });
  await putCart({ user, product, variant, quantity: 2 });

  // Reject raw card fields.
  const rejectedCheckout = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(user))
    .send({
      ...checkoutBody('sslcommerz'),
      cardNumber: '4111111111111111',
      cvc: '123',
      expiry: '12/29',
    });
  assert.equal(rejectedCheckout.status, 400);
  assert.match(rejectedCheckout.body.message, /Validation failed|Raw card details/i);

  // Valid card checkout.
  const checkoutRes = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(user))
    .set('Idempotency-Key', 'idem-checkout-card-1')
    .send({
      ...checkoutBody('sslcommerz'),
      paymentChannel: 'card',
      providerCode: 'visa',
      paymentMethodLabel: 'Visa Card',
    });
  assert.equal(checkoutRes.status, 201, JSON.stringify(checkoutRes.body));
  const orderId = checkoutRes.body.data.order._id;
  const payment = await Payment.findOne({ order: orderId });
  assert.equal(payment.paymentChannel, 'card');
  assert.equal(payment.paymentMethodLabel, 'Visa Card');

  // Reject forged IPN.
  const forgedIpn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({
      tran_id: payment.transactionId,
      val_id: 'VAL-FORGED-1',
      status: 'VALID',
      verify_sign: 'forged-md5-signature',
      verify_key: 'tran_id,val_id,status',
    });
  assert.equal(forgedIpn.status, 200);
  assert.equal(forgedIpn.body.data.verified, false);
  assert.equal(forgedIpn.body.data.reason, 'invalid_ipn_hash');
  assert.equal((await Order.findById(orderId)).paymentStatus, 'unpaid');

  // Reuse payment session.
  const firstInit = await request(app)
    .post('/api/v1/payments/initiate')
    .set('Authorization', bearer(user))
    .set('Idempotency-Key', 'idem-retry-123456')
    .send({ orderId, paymentChannel: 'card', providerCode: 'visa', paymentMethodLabel: 'Visa Card' });
  assert.equal(firstInit.status, 200);
  const dupInit = await request(app)
    .post('/api/v1/payments/initiate')
    .set('Authorization', bearer(user))
    .set('Idempotency-Key', 'idem-retry-123456')
    .send({ orderId, paymentChannel: 'card', providerCode: 'visa', paymentMethodLabel: 'Visa Card' });
  assert.equal(dupInit.status, 200);
  assert.equal(dupInit.body.data.tranId, firstInit.body.data.tranId);
  assert.equal(dupInit.body.data.reused, true);

  const currentPayment = await Payment.findOne({ order: orderId });

  // Reject incorrect gateway amount.
  validationPayload = {
    status: 'VALID',
    tran_id: currentPayment.transactionId,
    amount: '10.00',
    currency_type: 'BDT',
  };
  const wrongAmountIpn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send(signedIpn({ tranId: currentPayment.transactionId, valId: 'VAL-WRONG-AMT', amount: 10 }));
  assert.equal(wrongAmountIpn.status, 200);
  assert.equal(wrongAmountIpn.body.data.verified, false);
  assert.equal(wrongAmountIpn.body.data.reason, 'amount_mismatch');
  assert.equal((await Order.findById(orderId)).paymentStatus, 'failed');

  // Valid IPN marks payment paid.
  const freshInit = await request(app)
    .post('/api/v1/payments/initiate')
    .set('Authorization', bearer(user))
    .send({ orderId, paymentChannel: 'card', providerCode: 'visa', paymentMethodLabel: 'Visa Card' });
  assert.equal(freshInit.status, 200);
  const freshTranId = freshInit.body.data.tranId;
  const freshPayment = await Payment.findOne({ order: orderId });

  validationPayload = {
    status: 'VALID',
    tran_id: freshTranId,
    amount: Number(freshPayment.amount).toFixed(2),
    currency_type: 'BDT',
    card_no: '411111******4242',
    card_brand: 'VISA',
  };
  const validIpn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send(signedIpn({ tranId: freshTranId, valId: 'VAL-VALID-4242', amount: freshPayment.amount }));
  assert.equal(validIpn.status, 200);
  assert.equal(validIpn.body.data.verified, true);

  const paidOrder = await Order.findById(orderId).lean();
  const completedPayment = await Payment.findOne({ order: orderId }).lean();
  assert.equal(paidOrder.paymentStatus, 'paid');
  assert.equal(paidOrder.orderStatus, 'confirmed');
  assert.equal(completedPayment.status, 'completed');
  assert.deepEqual(completedPayment.maskedCard, { last4: '4242', brand: 'VISA' });

  const serializedDb = JSON.stringify({ paidOrder, completedPayment });
  assert.equal(serializedDb.includes('4111111111111111'), false);
  assert.equal(serializedDb.includes('cvc'), false);

  // Ignore duplicate IPN.
  const replaySameIpn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send(signedIpn({ tranId: freshTranId, valId: 'VAL-VALID-4242', amount: freshPayment.amount }));
  assert.equal(replaySameIpn.status, 200);
  assert.equal(replaySameIpn.body.data.verified, true);
  assert.equal(replaySameIpn.body.data.reason, 'already_completed');
  } finally {
    env.PAYMENT_SSLCOMMERZ_ENABLED = prevSsl;
  }
});

test('admin unseen-order count, mark-seen, mark-all-seen, shared visibility across admins, and role permissions', async () => {
  const admin1 = await makeUser('admin');
  const admin2 = await makeUser('admin');
  const customer = await makeUser('customer');
  const { product, variant } = await makeCatalog({ price: 300, stock: 10 });

  // Check customer and guest access.
  const unauthRes = await request(app).get('/api/admin/orders/unseen-count');
  assert.equal(unauthRes.status, 401);
  const customerRes = await request(app)
    .get('/api/admin/orders/unseen-count')
    .set('Authorization', bearer(customer));
  assert.equal(customerRes.status, 403);

  // No unseen orders.
  const count0 = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin1));
  assert.equal(count0.status, 200);
  assert.equal(count0.body.data.unseenCount, 0);

  // Two orders become unseen.
  await putCart({ user: customer, product, variant });
  const order1Res = await checkoutAs(customer, 'cod');
  assert.equal(order1Res.status, 201);
  assert.equal(order1Res.body.data.order.isSeen, false);

  const count1 = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin1));
  assert.equal(count1.body.data.unseenCount, 1);

  await putCart({ user: customer, product, variant });
  const order2Res = await checkoutAs(customer, 'cod');
  assert.equal(order2Res.status, 201);

  // Listing does not mark orders seen.
  const listRes = await request(app).get('/api/v1/orders/admin/all').set('Authorization', bearer(admin1));
  assert.equal(listRes.status, 200);
  const countAfterList = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin2));
  assert.equal(countAfterList.body.data.unseenCount, 2);

  // Customers cannot mark orders seen.
  const customerSeenAttempt = await request(app)
    .patch(`/api/admin/orders/${order1Res.body.data.order._id}/seen`)
    .set('Authorization', bearer(customer));
  assert.equal(customerSeenAttempt.status, 403);

  // Seen state is shared by admins.
  const seenOneRes = await request(app)
    .patch(`/api/admin/orders/${order1Res.body.data.order._id}/seen`)
    .set('Authorization', bearer(admin1));
  assert.equal(seenOneRes.status, 200);
  assert.equal(seenOneRes.body.data.order.isSeen, true);
  assert.equal(String(seenOneRes.body.data.order.seenBy), String(admin1._id));
  assert.equal(seenOneRes.body.data.unseenCount, 1);

  const countForAdmin2 = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin2));
  assert.equal(countForAdmin2.body.data.unseenCount, 1);

  // Status update marks order seen.
  await putCart({ user: customer, product, variant });
  const order3Res = await checkoutAs(customer, 'cod');
  assert.equal(order3Res.status, 201);
  const countBeforeStatus = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin1));
  assert.equal(countBeforeStatus.body.data.unseenCount, 2);

  const statusUpdateRes = await request(app)
    .put(`/api/v1/orders/admin/${order3Res.body.data.order._id}/status`)
    .set('Authorization', bearer(admin1))
    .send({ status: 'confirmed' });
  assert.equal(statusUpdateRes.status, 200);
  assert.equal(statusUpdateRes.body.data.isSeen, true);

  const countAfterStatus = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin2));
  assert.equal(countAfterStatus.body.data.unseenCount, 1);

  // Mark all seen.
  const markAllRes = await request(app)
    .patch('/api/admin/orders/mark-all-seen')
    .set('Authorization', bearer(admin2));
  assert.equal(markAllRes.status, 200);
  assert.equal(markAllRes.body.data.unseenCount, 0);

  const countAfterAll = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin1));
  assert.equal(countAfterAll.body.data.unseenCount, 0);
});

test('Phase 1: SSLCommerz disabled by default (404), BERA-YYMMDD-0001 concurrency, shared state machine, and AuditLog immutability', async () => {
  assert.equal(env.PAYMENT_SSLCOMMERZ_ENABLED, false);

  const configRes = await request(app).get('/api/v1/payments/config');
  assert.equal(configRes.status, 200);
  assert.equal(configRes.body.data.sslcommerzEnabled, false);
  assert.equal(configRes.body.data.gateway, null);

  const customer = await makeUser('customer');
  const { product, variant } = await makeCatalog({ price: 450, stock: 20 });
  await putCart({ user: customer, product, variant, quantity: 1 });

  const sslCheckout = await checkoutAs(customer, 'sslcommerz');
  assert.equal(sslCheckout.status, 400, JSON.stringify(sslCheckout.body));

  const fakeId = new mongoose.Types.ObjectId();
  for (const [method, pathUrl] of [
    ['post', '/api/v1/payments/initiate'],
    ['get', '/api/v1/payments/sslcommerz/success'],
    ['post', '/api/v1/payments/sslcommerz/fail'],
    ['get', '/api/v1/payments/sslcommerz/cancel'],
    ['post', '/api/v1/payments/sslcommerz/ipn'],
  ]) {
    const res = await request(app)[method](pathUrl).set('Authorization', bearer(customer)).send({ orderId: fakeId });
    assert.equal(res.status, 404, `Expected 404 on ${method.toUpperCase()} ${pathUrl}, got ${res.status}`);
  }

  // Concurrent COD order numbers stay unique.
  const u2 = await makeUser('customer');
  await putCart({ user: u2, product, variant, quantity: 1 });
  const [c1, c2] = await Promise.all([checkoutAs(customer, 'cod'), checkoutAs(u2, 'cod')]);
  assert.equal(c1.status, 201);
  assert.equal(c2.status, 201);
  assert.match(c1.body.data.order.orderNumber, /^BERA-\d{6}-\d{4}$/);
  assert.match(c2.body.data.order.orderNumber, /^BERA-\d{6}-\d{4}$/);
  assert.notEqual(c1.body.data.order.orderNumber, c2.body.data.order.orderNumber);
  assert.equal(c1.body.data.payment.gateway, null);

  // Reject invalid state transitions.
  const { canTransitionOrderStatus } = require('../../src/constants/orderStateMachine');
  assert.equal(
    canTransitionOrderStatus('awaiting_payment', 'shipped', { paymentMethod: 'bkash', paymentStatus: 'awaiting_verification' }).allowed,
    false,
  );
  assert.equal(
    canTransitionOrderStatus('confirmed', 'shipped', { paymentMethod: 'bkash', paymentStatus: 'awaiting_verification' }).allowed,
    false,
  );
  assert.equal(
    canTransitionOrderStatus('pending', 'confirmed', { paymentMethod: 'cod', paymentStatus: 'cod_pending' }).allowed,
    true,
  );

  // Audit logs are immutable.
  const AuditLog = require('../../src/modules/audit/auditLog.model');
  const { recordAuditLog } = require('../../src/modules/audit/auditLog.service');
  const entry = await recordAuditLog({
    actor: customer,
    action: 'phase1.test',
    targetType: 'Order',
    targetId: c1.body.data.order._id,
  });
  assert.ok(entry?._id);
  await assert.rejects(() => AuditLog.updateOne({ _id: entry._id }, { $set: { note: 'tampered' } }), /immutable/i);
  await assert.rejects(() => AuditLog.deleteOne({ _id: entry._id }), /immutable/i);
});

test('Phase 2: Admin payment settings without password re-entry, email confirm/revoke, QR sanitization, 2FA & shipping snapshot', async () => {
  const owner = await makeUser('owner');
  const admin = await makeUser('admin');
  const customer = await makeUser('customer');
  const AuditLog = require('../../src/modules/audit/auditLog.model');
  const PendingPaymentChange = require('../../src/modules/admin/pendingPaymentChange.model');
  const sharp = require('sharp');
  const totpUtil = require('../../src/utils/totp');

  // No payment methods before setup.
  const initialPub = await request(app).get('/api/v1/payments/config');
  assert.equal(initialPub.status, 200);
  assert.deepEqual(initialPub.body.data.manualMethods, []);
  assert.equal(initialPub.body.data.deliveryChargeInsideDhaka, 80);
  assert.equal(initialPub.body.data.deliveryChargeOutsideDhaka, 150);

  // Restrict payment settings changes.
  const adminAttempt = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(admin))
    .send({ number: '01712345678', currentPassword: 'Password123!', enabled: true });
  assert.equal(adminAttempt.status, 403);

  const custAttempt = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(customer))
    .send({ number: '01712345678', currentPassword: 'Password123!', enabled: true });
  assert.equal(custAttempt.status, 403);

  // Reject invalid QR uploads.
  const svgRes = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(owner))
    .field('number', '01712345678')
    .field('currentPassword', 'Password123!')
    .field('enabled', 'true')
    .attach('qrImage', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), {
      filename: 'qr.png',
      contentType: 'image/png',
    });
  assert.equal(svgRes.status, 400);
  assert.match(svgRes.body.message, /Invalid image format|SVG/i);

  const hugePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]), Buffer.alloc(2 * 1024 * 1024 + 100)]);
  const hugeRes = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(owner))
    .field('number', '01712345678')
    .field('currentPassword', 'Password123!')
    .attach('qrImage', hugePng, { filename: 'huge.png', contentType: 'image/png' });
  assert.equal(hugeRes.status, 400);

  // Validate payment numbers.
  const badNum = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(owner))
    .send({ number: '01200000000', currentPassword: 'Password123!', enabled: true });
  assert.equal(badNum.status, 400);

  // OAuth admins can request changes.
  const passwordlessAdmin = await makeUser('owner');
  const passwordlessChange = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(passwordlessAdmin))
    .send({ number: '01712345678', enabled: true });
  assert.equal(passwordlessChange.status, 200, JSON.stringify(passwordlessChange.body));

  // Confirm payment change by email.
  const validPng = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 128, g: 0, b: 0 } } })
    .png()
    .toBuffer();
  sentEmails.length = 0;
  const reqRes = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(owner))
    .field('number', '+880 1712-345678')
    .field('accountType', 'Merchant')
    .field('instructionsEn', 'Send exact amount <script>alert(1)</script>')
    .field('enabled', 'true')
    .field('currentPassword', 'Password123!')
    .attach('qrImage', validPng, { filename: 'bkash-qr.png', contentType: 'image/png' });
  assert.equal(reqRes.status, 200, JSON.stringify(reqRes.body));
  const confirmToken = reqRes.body.data.confirmToken;
  assert.ok(confirmToken);

  // Pending changes stay inactive.
  const beforeConfirmPub = await request(app).get('/api/v1/payments/config');
  assert.deepEqual(beforeConfirmPub.body.data.manualMethods, []);
  assert.ok(sentEmails.length >= 2); // Confirmation and owner alerts.

  // Apply token once and log change.
  const confirmRes = await request(app).post('/api/v1/admin/payment-settings/confirm').send({ token: confirmToken });
  assert.equal(confirmRes.status, 200, JSON.stringify(confirmRes.body));

  const replayRes = await request(app).post('/api/v1/admin/payment-settings/confirm').send({ token: confirmToken });
  assert.equal(replayRes.status, 410);

  const afterConfirmPub = await request(app).get('/api/v1/payments/config');
  assert.deepEqual(afterConfirmPub.body.data.manualMethods, []);
  assert.equal(afterConfirmPub.body.data.gateway, null);
  assert.equal(afterConfirmPub.body.data.codEnabled, true);

  // Mask payment data by role.
  const adminView = await request(app).get('/api/v1/admin/settings').set('Authorization', bearer(admin));
  assert.equal(adminView.body.data.manualPaymentMethods.bkash.number, '017****678');
  const ownerView = await request(app).get('/api/v1/admin/settings').set('Authorization', bearer(owner));
  assert.equal(ownerView.body.data.manualPaymentMethods.bkash.number, '01712345678');
  assert.ok(ownerView.body.data.paymentSettingsMeta.lastChangedAt);

  // Reject expired token.
  const reqExp = await request(app)
    .post('/api/v1/admin/payment-settings/rocket')
    .set('Authorization', bearer(owner))
    .send({ number: '017123456789', accountType: 'Personal', enabled: true, currentPassword: 'Password123!' });
  assert.equal(reqExp.status, 200);
  await PendingPaymentChange.updateOne(
    { _id: reqExp.body.data.pendingChange._id },
    { $set: { expiresAt: new Date(Date.now() - 1000) } },
  );
  const expConfirm = await request(app).post('/api/v1/admin/payment-settings/confirm').send({ token: reqExp.body.data.confirmToken });
  assert.equal(expConfirm.status, 410);

  // Revoke suspicious changes.
  const reqRevoke = await request(app)
    .post('/api/v1/admin/payment-settings/nagad')
    .set('Authorization', bearer(owner))
    .send({ number: '01812345678', accountType: 'Personal', enabled: true, currentPassword: 'Password123!' });
  assert.equal(reqRevoke.status, 200);
  const revokeRes = await request(app).post('/api/v1/admin/payment-settings/revoke').send({ token: reqRevoke.body.data.revokeToken });
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.body.data.locked, true);

  const lockedAttempt = await request(app)
    .post('/api/v1/admin/payment-settings/bkash')
    .set('Authorization', bearer(owner))
    .send({ number: '01799999999', currentPassword: 'Password123!' });
  assert.equal(lockedAttempt.status, 403);
  assert.ok((await AuditLog.countDocuments({ action: 'payment_setting.revoked_and_locked' })) >= 1);

  // Configure owner 2FA.
  const totpSetup = await request(app).post('/api/v1/auth/2fa/setup').set('Authorization', bearer(owner));
  assert.equal(totpSetup.status, 200);
  const totpSecret = totpSetup.body.data.secretBase32;
  const code = totpUtil.generateHotp(totpSecret, Math.floor(Date.now() / 1000 / 30));
  const totpEnable = await request(app)
    .post('/api/v1/auth/2fa/enable')
    .set('Authorization', bearer(owner))
    .send({ secret: totpSecret, code, currentPassword: 'Password123!' });
  assert.equal(totpEnable.status, 200);
  assert.equal(totpEnable.body.data.totpEnabled, true);

  // Rate changes affect new orders only.
  const { product, variant } = await makeCatalog({ price: 500, stock: 10 });
  await putCart({ user: customer, product, variant, quantity: 1 });
  const dhakaOrder = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(customer))
    .send({
      ...checkoutBody('cod'),
      shippingAddress: { ...checkoutBody('cod').shippingAddress, district: 'Dhaka', area: 'Banani' },
    });
  assert.equal(dhakaOrder.status, 201);
  assert.equal(dhakaOrder.body.data.order.pricing.shippingCharge, 80);
  assert.equal(dhakaOrder.body.data.order.pricing.total, 580);

  await putCart({ user: customer, product, variant, quantity: 1 });
  const sylhetOrder = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(customer))
    .send({
      ...checkoutBody('cod'),
      shippingAddress: { ...checkoutBody('cod').shippingAddress, city: 'Sylhet', district: 'Sylhet', division: 'Sylhet' },
    });
  assert.equal(sylhetOrder.status, 201);
  assert.equal(sylhetOrder.body.data.order.pricing.shippingCharge, 150);
  assert.equal(sylhetOrder.body.data.order.pricing.total, 650);

  await request(app)
    .put('/api/v1/admin/settings')
    .set('Authorization', bearer(admin))
    .send({ deliveryChargeInsideDhaka: 110, deliveryChargeOutsideDhaka: 220, insideDhakaDistricts: ['Dhaka', 'Gazipur'] });

  await putCart({ user: customer, product, variant, quantity: 1 });
  const gazipurOrder = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(customer))
    .send({
      ...checkoutBody('cod'),
      shippingAddress: { ...checkoutBody('cod').shippingAddress, district: 'Gazipur' },
    });
  assert.equal(gazipurOrder.status, 201);
  assert.equal(gazipurOrder.body.data.order.pricing.shippingCharge, 110);
  // Existing rate stays unchanged.
  assert.equal((await Order.findById(dhakaOrder.body.data.order._id)).pricing.shippingCharge, 80);
});

test.skip('Legacy mobile-banking checkout matrix, COD protection, expiry job & Owner delete', async () => {
  const owner = await makeUser('owner');
  const admin = await makeUser('admin');
  const customer = await makeUser('customer');
  const customer2 = await makeUser('customer');
  const sharp = require('sharp');
  const Counter = require('../../src/models/counter.model');
  const PaymentAttempt = require('../../src/modules/payment/paymentAttempt.model');
  const AuditLog = require('../../src/modules/audit/auditLog.model');

  // Enable bKash.
  await Settings.findOneAndUpdate(
    {},
    {
      $set: {
        codEnabled: true,
        deliveryChargeInsideDhaka: 80,
        deliveryChargeOutsideDhaka: 150,
        codMaxPerPhonePerDay: 2,
        manualPaymentMethods: {
          bkash: {
            number: '01712345678',
            accountType: 'Personal',
            instructionsEn: 'Send Money',
            instructionsBn: 'টাকা পাঠান',
            enabled: true,
          },
          nagad: { number: '01812345678', accountType: 'Personal', enabled: true },
          rocket: { number: '', accountType: 'Personal', enabled: false },
        },
      },
    },
    { upsert: true },
  );
  settingsService.invalidateSettingsCache();

  // 1. Checkout integrity and idempotency.
  const { product, variant } = await makeCatalog({ price: 1200, stock: 10 });
  await putCart({ user: customer, product, variant, quantity: 1 });
  const tamperedRes = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(customer))
    .set('Idempotency-Key', 'idem-tamper-check-1')
    .send({
      ...checkoutBody('bkash'),
      total: 1,
      subtotal: 1,
      shippingCharge: 0,
      pricing: { total: 1, shippingCharge: 0, subtotal: 1 },
    });
  assert.equal(tamperedRes.status, 201, JSON.stringify(tamperedRes.body));
  const orderId = tamperedRes.body.data.order._id;
  assert.equal(tamperedRes.body.data.order.pricing.subtotal, 1200);
  assert.equal(tamperedRes.body.data.order.pricing.shippingCharge, 80);
  assert.equal(tamperedRes.body.data.order.pricing.total, 1280);
  assert.equal(tamperedRes.body.data.order.orderStatus, 'awaiting_payment');
  assert.equal(tamperedRes.body.data.order.paymentStatus, 'unpaid');
  assert.equal(tamperedRes.body.data.payment.gateway, null);

  // Reuse idempotency key.
  const replayCheckout = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(customer))
    .set('Idempotency-Key', 'idem-tamper-check-1')
    .send(checkoutBody('bkash'));
  assert.equal(replayCheckout.status, 201);
  assert.equal(replayCheckout.body.data.reused, true);
  assert.equal(replayCheckout.body.data.order._id, orderId);

  // 2. Validate payment screenshots and TrxIDs.
  const svgAttempt = await request(app)
    .post('/api/v1/payments/manual/submit')
    .set('Authorization', bearer(customer))
    .field('orderId', orderId)
    .field('provider', 'bkash')
    .field('trxId', 'BKA11223344')
    .field('senderNumber', '01755556666')
    .attach('screenshot', Buffer.from('<svg></svg>'), { filename: 'proof.png', contentType: 'image/png' });
  assert.equal(svgAttempt.status, 400);

  const validPng = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 100, g: 10, b: 10 } } }).png().toBuffer();
  const submit1 = await request(app)
    .post('/api/v1/payments/manual/submit')
    .set('Authorization', bearer(customer))
    .field('orderId', orderId)
    .field('provider', 'bkash')
    .field('trxId', ' bka11223344 ')
    .field('senderNumber', '01755556666')
    .attach('screenshot', validPng, { filename: 'proof.png', contentType: 'image/png' });
  assert.equal(submit1.status, 201, JSON.stringify(submit1.body));
  assert.equal(submit1.body.data.order.paymentStatus, 'awaiting_verification');
  assert.equal(submit1.body.data.attempt.trxId, 'BKA11223344');

  // Block unverified prepaid orders.
  const shipBlocked = await request(app)
    .put(`/api/v1/orders/admin/${orderId}/status`)
    .set('Authorization', bearer(admin))
    .send({ status: 'confirmed' });
  assert.equal(shipBlocked.status, 400);

  // Allow one TrxID correction.
  const correct1 = await request(app)
    .patch(`/api/v1/payments/manual/${orderId}/correct`)
    .set('Authorization', bearer(customer))
    .send({ trxId: 'BKA99887766' });
  assert.equal(correct1.status, 200);
  assert.equal(correct1.body.data.attempt.trxId, 'BKA99887766');

  const correct2 = await request(app)
    .patch(`/api/v1/payments/manual/${orderId}/correct`)
    .set('Authorization', bearer(customer))
    .send({ trxId: 'BKA00001111' });
  assert.equal(correct2.status, 409);

  // Only admins verify payments.
  const nonAdminVerify = await request(app)
    .post(`/api/v1/payments/admin/${orderId}/verify`)
    .set('Authorization', bearer(customer))
    .send({ action: 'verify', receivedAmount: 1280 });
  assert.equal(nonAdminVerify.status, 403);

  // Retry rejected and partial payments.
  const rejectRes = await request(app)
    .post(`/api/v1/payments/admin/${orderId}/verify`)
    .set('Authorization', bearer(admin))
    .send({ action: 'reject', rejectionReason: 'Screenshot blurry, TrxID mismatch' });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.body.data.order.paymentStatus, 'rejected');
  assert.equal(rejectRes.body.data.order.orderStatus, 'awaiting_payment');

  const resubmit1 = await request(app)
    .post('/api/v1/payments/manual/submit')
    .set('Authorization', bearer(customer))
    .send({ orderId, provider: 'bkash', trxId: 'BKA22334455', senderNumber: '01755556666' });
  assert.equal(resubmit1.status, 201);

  // Reject duplicate TrxID.
  await putCart({ user: customer2, product, variant, quantity: 1 });
  const order2Res = await request(app)
    .post('/api/v1/orders/checkout')
    .set('Authorization', bearer(customer2))
    .send(checkoutBody('bkash'));
  const order2Id = order2Res.body.data.order._id;
  const dupTrxRes = await request(app)
    .post('/api/v1/payments/manual/submit')
    .set('Authorization', bearer(customer2))
    .send({ orderId: order2Id, provider: 'bkash', trxId: 'BKA22334455', senderNumber: '01766667777' });
  assert.equal(dupTrxRes.status, 409);

  // Partial payment keeps shipping blocked.
  const partialRes = await request(app)
    .post(`/api/v1/payments/admin/${orderId}/verify`)
    .set('Authorization', bearer(admin))
    .send({ action: 'verify', receivedAmount: 800 });
  assert.equal(partialRes.status, 200);
  assert.equal(partialRes.body.data.order.paymentStatus, 'partial');
  assert.equal(partialRes.body.data.order.balanceDue, 480);

  const shipBlockedPartial = await request(app)
    .put(`/api/v1/orders/admin/${orderId}/status`)
    .set('Authorization', bearer(admin))
    .send({ status: 'shipped' });
  assert.equal(shipBlockedPartial.status, 400);

  // Confirm balance before shipping.
  await request(app)
    .post('/api/v1/payments/manual/submit')
    .set('Authorization', bearer(customer))
    .send({ orderId, provider: 'bkash', trxId: 'BKA77889900', senderNumber: '01755556666' });
  const finalPaidRes = await request(app)
    .post(`/api/v1/payments/admin/${orderId}/verify`)
    .set('Authorization', bearer(admin))
    .send({ action: 'verify', receivedAmount: 480 });
  assert.equal(finalPaidRes.status, 200);
  assert.equal(finalPaidRes.body.data.order.paymentStatus, 'paid');
  assert.equal(finalPaidRes.body.data.order.orderStatus, 'confirmed');
  assert.equal(finalPaidRes.body.data.order.balanceDue, 0);

  // Protect overpaid and paid orders.
  await request(app)
    .post('/api/v1/payments/manual/submit')
    .set('Authorization', bearer(customer2))
    .send({ orderId: order2Id, provider: 'bkash', trxId: 'BKAOVER1234', senderNumber: '01766667777' });
  const overpaidNoNote = await request(app)
    .post(`/api/v1/payments/admin/${order2Id}/verify`)
    .set('Authorization', bearer(admin))
    .send({ action: 'verify', receivedAmount: 1350 });
  assert.equal(overpaidNoNote.status, 400);
  const overpaidWithNote = await request(app)
    .post(`/api/v1/payments/admin/${order2Id}/verify`)
    .set('Authorization', bearer(admin))
    .send({ action: 'verify', receivedAmount: 1350, adminNote: 'Overpaid by 70 BDT; refund to bKash' });
  assert.equal(overpaidWithNote.status, 200);
  assert.equal(overpaidWithNote.body.data.order.paymentStatus, 'overpaid');
  assert.equal(overpaidWithNote.body.data.order.overpaidBy, 70);

  const deletePaidAttempt = await request(app)
    .delete(`/api/v1/orders/admin/${orderId}`)
    .set('Authorization', bearer(owner))
    .send({ reason: 'Should fail on paid order' });
  assert.equal(deletePaidAttempt.status, 403);

  // 3. Prevent overselling under concurrency.
  const { product: scarceProd, variant: scarceVar } = await makeCatalog({ price: 900, stock: 1 });
  const racer1 = await makeUser('customer');
  const racer2 = await makeUser('customer');
  await putCart({ user: racer1, product: scarceProd, variant: scarceVar, quantity: 1 });
  await putCart({ user: racer2, product: scarceProd, variant: scarceVar, quantity: 1 });
  const [race1, race2] = await Promise.all([
    request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(racer1)).send(checkoutBody('bkash')),
    request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(racer2)).send(checkoutBody('bkash')),
  ]);
  const statuses = [race1.status, race2.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  assert.equal((await ProductVariant.findById(scarceVar._id)).stock, 0);

  // Expiry releases stock once.
  const winnerOrderId = race1.status === 201 ? race1.body.data.order._id : race2.body.data.order._id;
  await Order.updateOne({ _id: winnerOrderId }, { $set: { paymentExpiresAt: new Date(Date.now() - 60_000) } });

  const prevJobSecret = env.JOBS_SECRET;
  env.JOBS_SECRET = 'test-job-secret-token';
  try {
    const unauthJob = await request(app).post('/api/jobs/expire-orders').send({});
    assert.equal(unauthJob.status, 401);

    const jobRun1 = await request(app).post('/api/jobs/expire-orders').set('X-Job-Secret', 'test-job-secret-token').send({});
    assert.equal(jobRun1.status, 200);
    assert.equal((await Order.findById(winnerOrderId)).orderStatus, 'expired');
    assert.equal((await ProductVariant.findById(scarceVar._id)).stock, 1);

    // Repeat expiry safely.
    await request(app).post('/api/jobs/expire-orders').set('X-Job-Secret', 'test-job-secret-token').send({});
    assert.equal((await ProductVariant.findById(scarceVar._id)).stock, 1);
  } finally {
    env.JOBS_SECRET = prevJobSecret;
  }

  // Restrict order deletion by role.
  const adminDel = await request(app)
    .delete(`/api/v1/orders/admin/${winnerOrderId}`)
    .set('Authorization', bearer(admin))
    .send({ reason: 'Admin attempt should fail' });
  assert.equal(adminDel.status, 403);

  const ownerDel = await request(app)
    .delete(`/api/v1/orders/admin/${winnerOrderId}`)
    .set('Authorization', bearer(owner))
    .send({ reason: 'Expired test order cleanup' });
  assert.equal(ownerDel.status, 200);
  assert.ok((await AuditLog.countDocuments({ action: 'order.owner_permanently_deleted' })) >= 1);

  // 4. COD delivery and OTP checks.
  await Settings.findOneAndUpdate({}, { $set: { codRequireFirstOrderOtp: true, codMaxPerPhonePerDay: 2 } });
  settingsService.invalidateSettingsCache();
  await putCart({ user: customer, product, variant, quantity: 1 });
  const codBody = { ...checkoutBody('cod'), shippingAddress: { ...checkoutBody('cod').shippingAddress, phone: '01912345678' } };
  const otpRequiredRes = await request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(customer)).send(codBody);
  assert.equal(otpRequiredRes.status, 403);

  const sendOtp = await request(app).post('/api/v1/orders/cod-otp/send').send({ phone: '01912345678' });
  assert.equal(sendOtp.status, 200);
  const verifyOtp = await request(app).post('/api/v1/orders/cod-otp/verify').send({ phone: '01912345678', code: sendOtp.body.data.devOtp });
  assert.equal(verifyOtp.status, 200);

  const codPlaced = await request(app).post('/api/v1/orders/checkout').set('Authorization', bearer(customer)).send(codBody);
  assert.equal(codPlaced.status, 201);
  const codId = codPlaced.body.data.order._id;
  for (const nextSt of ['confirmed', 'processing', 'shipped', 'delivered']) {
    const stepRes = await request(app)
      .put(`/api/v1/orders/admin/${codId}/status`)
      .set('Authorization', bearer(admin))
      .send({ status: nextSt });
    assert.equal(stepRes.status, 200, JSON.stringify(stepRes.body));
  }
  const deliveredCod = await Order.findById(codId).lean();
  assert.equal(deliveredCod.paymentStatus, 'cod_collected');
  assert.ok(deliveredCod.collectedAt);
  assert.equal(String(deliveredCod.collectedBy), String(admin._id));

  // Ensure sensitive payment data is redacted.
  const allDbJson = JSON.stringify({
    orders: await Order.find({}).lean(),
    attempts: await PaymentAttempt.find({}).lean(),
    counters: await Counter.find({}).lean(),
  });
  assert.equal(allDbJson.includes('cardNumber'), false);
  assert.equal(allDbJson.includes('cvc'), false);
});

test('Phase 5: Analytics tracking, bot/admin exclusion, visitor->user login linking, abandoned carts, viewed-not-purchased & 90d TTL', async () => {
  const AnalyticsEvent = require('../../src/modules/analytics/analyticsEvent.model');
  const DailyAnalytics = require('../../src/modules/analytics/dailyAnalytics.model');
  const admin = await makeUser('admin');
  const customer = await makeUser('customer');
  const { product: prodViewedOnly, variant: v1 } = await makeCatalog({ price: 950, stock: 5 });
  const { product: prodAbandoned, variant: v2 } = await makeCatalog({ price: 1450, stock: 5 });

  // 1. Exclude bots and admins.
  const botRes = await request(app)
    .post('/api/v1/analytics/events')
    .set('User-Agent', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')
    .send({ eventType: 'product_view', visitorId: 'vis-bot-1', productId: prodViewedOnly._id.toString() });
  assert.equal(botRes.status, 202);
  assert.equal(botRes.body.data.tracked, false);

  const adminViewRes = await request(app)
    .post('/api/v1/analytics/events')
    .set('Authorization', bearer(admin))
    .send({ eventType: 'product_view', visitorId: 'vis-admin-1', productId: prodViewedOnly._id.toString() });
  assert.equal(adminViewRes.status, 202);
  assert.equal(adminViewRes.body.data.tracked, false);

  // 2. Link guest events after login.
  const guestVisitorId = 'vis-guest-9988';
  const view1 = await request(app)
    .post('/api/v1/analytics/events')
    .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0')
    .send({
      eventType: 'product_view',
      visitorId: guestVisitorId,
      productId: prodViewedOnly._id.toString(),
      referrer: 'https://google.com',
      path: '/products/winter-knit',
    });
  assert.equal(view1.status, 202);
  assert.equal(view1.body.data.tracked, true);

  const searchRes = await request(app)
    .post('/api/v1/analytics/events')
    .send({ eventType: 'search', visitorId: guestVisitorId, searchQuery: 'winter sweater' });
  assert.equal(searchRes.status, 202);
  assert.equal(searchRes.body.data.tracked, true);

  const loginRes = await request(app)
    .post('/api/v1/auth/login')
    .set('X-Visitor-Id', guestVisitorId)
    .send({ email: customer.email, password: 'Password123!' });
  assert.equal(loginRes.status, 200);

  const linkedEvents = await AnalyticsEvent.find({ visitorId: guestVisitorId }).lean();
  assert.equal(linkedEvents.length, 2);
  assert.ok(linkedEvents.every((ev) => String(ev.userId) === String(customer._id)));

  // 3. Track carts, checkout, and orders.
  await putCart({ user: customer, product: prodAbandoned, variant: v2, quantity: 2 });
  await Cart.updateOne(
    { user: customer._id },
    { $set: { updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } },
    { timestamps: false },
  );

  // Keep one viewed product unpurchased.
  const nonAdminOverview = await request(app)
    .get('/api/v1/analytics/admin/overview')
    .set('Authorization', bearer(customer));
  assert.equal(nonAdminOverview.status, 403);

  const overview = await request(app)
    .get('/api/v1/analytics/admin/overview?days=30&abandonedAfterMinutes=30')
    .set('Authorization', bearer(admin));
  assert.equal(overview.status, 200, JSON.stringify(overview.body));
  assert.ok(overview.body.data.summary.productViews >= 1);
  assert.ok(overview.body.data.summary.searches >= 1);
  assert.ok(overview.body.data.viewedNotPurchased.some((p) => String(p._id) === String(prodViewedOnly._id)));
  assert.ok(overview.body.data.abandonedCarts.some((c) => c.customerEmail === customer.email && c.itemCount === 2));

  const prodStats = await request(app)
    .get(`/api/v1/analytics/admin/products/${prodViewedOnly._id}`)
    .set('Authorization', bearer(admin));
  assert.equal(prodStats.status, 200);
  assert.equal(prodStats.body.data.viewCount, 1);
  assert.equal(prodStats.body.data.purchaseCount, 0);

  const visitors = await request(app)
    .get('/api/v1/analytics/admin/visitors?page=1&limit=10&days=30')
    .set('Authorization', bearer(admin));
  assert.equal(visitors.status, 200, JSON.stringify(visitors.body));
  assert.ok(visitors.body.data.visitors.some((visitor) => visitor.productViews >= 1));
  assert.equal(visitors.body.data.pagination.page, 1);

  const topProducts = await request(app)
    .get('/api/v1/analytics/admin/top-products?page=1&limit=10')
    .set('Authorization', bearer(admin));
  assert.equal(topProducts.status, 200, JSON.stringify(topProducts.body));
  assert.ok(topProducts.body.data.products.some((product) => String(product._id) === String(prodViewedOnly._id)));
  assert.equal(topProducts.body.data.pagination.page, 1);

  assert.ok(overview.body.data.daily.some((row) => row.uniqueVisitors >= 1));

  const dailyCount = await DailyAnalytics.countDocuments();
  assert.ok(dailyCount >= 1);

  // Check event TTL index.
  const indexes = AnalyticsEvent.schema.indexes();
  assert.ok(indexes.some(([keys, opts]) => keys.createdAt === 1 && opts.expireAfterSeconds === 90 * 24 * 60 * 60));
});

test('COD-only checkout hides prepaid methods, rejects non-COD requests, and ignores legacy COD toggles', async () => {
  await Settings.findOneAndUpdate(
    {},
    {
      $set: {
        codEnabled: false,
        codRequireAdvanceShipping: true,
        sslcommerzEnabled: true,
        manualPaymentMethods: { bkash: { enabled: true, number: '01712345678' } },
      },
    },
    { upsert: true, setDefaultsOnInsert: true },
  );
  settingsService.invalidateSettingsCache();

  const user = await makeUser();
  const { product, variant } = await makeCatalog({ price: 100, stock: 4 });
  await putCart({ user, product, variant });

  const config = await request(app).get('/api/v1/payments/config');
  assert.equal(config.status, 200);
  assert.equal(config.body.data.codEnabled, true);
  assert.equal(config.body.data.gateway, null);
  assert.deepEqual(config.body.data.manualMethods, []);
  assert.equal(config.body.data.codRequireAdvanceShipping, false);

  const rejected = await checkoutAs(user, 'sslcommerz');
  assert.equal(rejected.status, 400);
  assert.equal(await Order.countDocuments(), 0);
  assert.equal((await ProductVariant.findById(variant._id)).stock, 4);

  const placed = await checkoutAs(user, 'cod');
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  assert.equal(placed.body.data.order.paymentMethod, 'cod');
  assert.equal(placed.body.data.order.orderStatus, 'pending');
  assert.equal(placed.body.data.order.paymentStatus, 'cod_pending');
  assert.equal(placed.body.data.order.codAdvanceRequiredAmount, 0);

  const cancelled = await request(app)
    .post(`/api/v1/orders/${placed.body.data.order._id}/cancel`)
    .set('Authorization', bearer(user))
    .send({ reason: 'Changed my mind' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  const deleted = await request(app)
    .delete(`/api/v1/orders/${placed.body.data.order._id}`)
    .set('Authorization', bearer(user))
    .send({ reason: 'Remove cancelled order' });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.equal(await Order.exists({ _id: placed.body.data.order._id }), null);
  assert.equal(await Payment.exists({ order: placed.body.data.order._id }), null);
});


test('AI Support Chat answers live stock/colours, guides ordering without placing orders, escalates critical issues, and supports admin takeover', async () => {
  const admin = await makeUser('admin');
  const customer = await makeUser('customer');
  const { product } = await makeCatalog({ price: 1450, stock: 7 });
  const visitorId = 'visitor-chat-test-001';

  // 1. Initial session creation returns welcome message.
  const sessionRes = await request(app)
    .get('/api/v1/chat/session')
    .query({ visitorId });
  assert.equal(sessionRes.status, 200, JSON.stringify(sessionRes.body));
  assert.equal(sessionRes.body.data.session.status, 'ai_active');
  assert.equal(sessionRes.body.data.messages.length, 1);

  // 1b. Greeting "hi" replies like a human and NEVER dumps products.
  const hiMsg = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId, message: 'hi' });
  assert.equal(hiMsg.status, 201);
  assert.equal(hiMsg.body.data.replyMessage.suggestedProducts.length, 0);
  assert.match(hiMsg.body.data.replyMessage.text, /hi|help|welcome|sohojogita/i);

  // 1c. Asking for a colour not in stock ("black kichu ase?") honestly says unavailable and does NOT dump unrelated products.
  const missingColorMsg = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId, message: 'black kichu ase?' });
  assert.equal(missingColorMsg.status, 201);
  assert.equal(missingColorMsg.body.data.replyMessage.suggestedProducts.length, 0);
  assert.match(missingColorMsg.body.data.replyMessage.text, /black/i);
  assert.match(missingColorMsg.body.data.replyMessage.text, /nei|don't have|নেই/i);

  // 2. Live stock, colour & size inquiry returns real DB stock and suggested product link.
  const stockMsg = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId, message: `Is ${product.name} available in stock and what colour?` });
  assert.equal(stockMsg.status, 201, JSON.stringify(stockMsg.body));
  assert.ok(stockMsg.body.data.replyMessage);
  assert.match(stockMsg.body.data.replyMessage.text, /7/i);
  assert.ok(
    stockMsg.body.data.replyMessage.suggestedProducts.some((p) => p.slug === product.slug),
    JSON.stringify(stockMsg.body.data.replyMessage.suggestedProducts),
  );

  // 3. Direct order request guides the customer step-by-step and NEVER places an order.
  const orderGuideMsg = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId, message: 'Please place an order for me right now' });
  assert.equal(orderGuideMsg.status, 201);
  assert.match(orderGuideMsg.body.data.replyMessage.text, /product page|checkout|Add to Cart|Order now/i);
  assert.equal(await Order.countDocuments(), 0);

  // 4. Critical complaint escalates session to needs_human and captures phone number.
  const escalateMsg = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId, message: 'My sweater arrived damaged, I need a refund urgently. 01711223344' });
  assert.equal(escalateMsg.status, 201);
  assert.equal(escalateMsg.body.data.session.status, 'needs_human');
  assert.equal(escalateMsg.body.data.session.customerPhone, '01711223344');
  assert.equal(escalateMsg.body.data.replyMessage.escalated, true);

  const sessionId = escalateMsg.body.data.session._id;

  // 5. Non-admin cannot access admin chat inbox.
  const forbiddenRes = await request(app)
    .get('/api/v1/chat/admin/sessions')
    .set('Authorization', bearer(customer));
  assert.equal(forbiddenRes.status, 403);

  // 6. Admin lists sessions and sees escalated count.
  const adminList = await request(app)
    .get('/api/v1/chat/admin/sessions')
    .set('Authorization', bearer(admin));
  assert.equal(adminList.status, 200, JSON.stringify(adminList.body));
  assert.ok(adminList.body.data.needsHumanCount >= 1);
  assert.ok(adminList.body.data.sessions.some((s) => String(s._id) === String(sessionId)));

  // 7. Admin replies manually -> switches to human_active and pauses AI.
  const adminReply = await request(app)
    .post(`/api/v1/chat/admin/sessions/${sessionId}/reply`)
    .set('Authorization', bearer(admin))
    .send({ message: 'Hi! Our support lead is checking your replacement right now.' });
  assert.equal(adminReply.status, 201, JSON.stringify(adminReply.body));
  assert.equal(adminReply.body.data.session.status, 'human_active');

  const followUpWhileHuman = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId, message: 'Thank you, waiting for your call.' });
  assert.equal(followUpWhileHuman.status, 201);
  assert.equal(followUpWhileHuman.body.data.replyMessage, null);

  // 8. Admin hands chat back to AI -> ai_active.
  const handBack = await request(app)
    .patch(`/api/v1/chat/admin/sessions/${sessionId}/status`)
    .set('Authorization', bearer(admin))
    .send({ status: 'ai_active' });
  assert.equal(handBack.status, 200);
  assert.equal(handBack.body.data.status, 'ai_active');
});


test('Admin Banner Management supports image upload, public listing, update/replace, reorder, delete, and RBAC', async () => {
  const cloudinary = require('cloudinary').v2;
  const sharp = require('sharp');
  const prevUploadStream = cloudinary.uploader.upload_stream;
  const prevDestroy = cloudinary.uploader.destroy;
  let uploadCounter = 0;
  const destroyedIds = [];

  cloudinary.uploader.upload_stream = (_options, cb) => {
    uploadCounter += 1;
    const id = `bera/banners/test-banner-${uploadCounter}`;
    return {
      end: () =>
        cb(null, {
          secure_url: `https://res.cloudinary.com/bera-test/image/upload/${id}.webp`,
          public_id: id,
          width: 1600,
          height: 800,
          format: 'webp',
        }),
    };
  };
  cloudinary.uploader.destroy = async (publicId) => {
    destroyedIds.push(publicId);
    return { result: 'ok' };
  };

  try {
    const admin = await makeUser('admin');
    const customer = await makeUser('customer');
    const pngBuffer = await sharp({
      create: { width: 64, height: 32, channels: 3, background: { r: 128, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();

    // Non-admin blocked from uploading banners
    const forbidden = await request(app)
      .post('/api/v1/banners')
      .set('Authorization', bearer(customer))
      .field('title', 'Unauthorized Banner')
      .attach('image', pngBuffer, { filename: 'banner.png', contentType: 'image/png' });
    assert.equal(forbidden.status, 403);

    // Admin uploads two hero banners
    const create1 = await request(app)
      .post('/api/v1/banners')
      .set('Authorization', bearer(admin))
      .field('placement', 'hero')
      .field('eyebrow', 'Winter Edit')
      .field('title', 'Warmth tailored to')
      .field('highlight', 'your style.')
      .field('subtitle', 'Soft merino sweaters and cozy knits.')
      .field('ctaLabel', 'Shop Winter')
      .field('ctaHref', '/products?isNewArrival=true')
      .attach('image', pngBuffer, { filename: 'hero1.png', contentType: 'image/png' });
    assert.equal(create1.status, 201, JSON.stringify(create1.body));
    const banner1Id = create1.body.data._id;

    const create2 = await request(app)
      .post('/api/v1/banners')
      .set('Authorization', bearer(admin))
      .field('placement', 'hero')
      .field('title', 'Festive Elegance')
      .attach('image', pngBuffer, { filename: 'hero2.png', contentType: 'image/png' });
    assert.equal(create2.status, 201, JSON.stringify(create2.body));
    const banner2Id = create2.body.data._id;

    // Public endpoint returns active hero slides in sort order
    const pubRes = await request(app).get('/api/v1/banners');
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.body.data.hero.length, 2);
    assert.equal(String(pubRes.body.data.hero[0]._id), String(banner1Id));

    // Reorder slides -> banner2 becomes first
    const reorderRes = await request(app)
      .patch('/api/v1/banners/reorder')
      .set('Authorization', bearer(admin))
      .send({ orderedIds: [banner2Id, banner1Id] });
    assert.equal(reorderRes.status, 200, JSON.stringify(reorderRes.body));

    const pubAfterReorder = await request(app).get('/api/v1/banners');
    assert.equal(String(pubAfterReorder.body.data.hero[0]._id), String(banner2Id));

    // Update banner1 image -> old Cloudinary asset deleted
    const updateRes = await request(app)
      .put(`/api/v1/banners/${banner1Id}`)
      .set('Authorization', bearer(admin))
      .field('title', 'Updated Winter Headline')
      .attach('image', pngBuffer, { filename: 'hero1-new.png', contentType: 'image/png' });
    assert.equal(updateRes.status, 200, JSON.stringify(updateRes.body));
    assert.equal(updateRes.body.data.title, 'Updated Winter Headline');
    assert.ok(destroyedIds.includes('bera/banners/test-banner-1'));

    // Delete banner2 -> removed from public listing and storage
    const delRes = await request(app)
      .delete(`/api/v1/banners/${banner2Id}`)
      .set('Authorization', bearer(admin));
    assert.equal(delRes.status, 200);
    assert.ok(destroyedIds.includes('bera/banners/test-banner-2'));

    const pubFinal = await request(app).get('/api/v1/banners');
    assert.equal(pubFinal.body.data.hero.length, 1);
    assert.equal(String(pubFinal.body.data.hero[0]._id), String(banner1Id));
  } finally {
    cloudinary.uploader.upload_stream = prevUploadStream;
    cloudinary.uploader.destroy = prevDestroy;
  }
});


test('Admin can soft-delete any order without restriction while preserving it in MongoDB, and AI chat shares owner contact 01577361304', async () => {
  const admin = await makeUser('admin');
  const customer = await makeUser('customer');
  const { product, variant } = await makeCatalog({ price: 500, stock: 5 });

  // Place a COD order and mark it confirmed (previously blocked from admin delete)
  await putCart({ user: customer, product, variant, quantity: 1 });
  const placed = await checkoutAs(customer, 'cod');
  assert.equal(placed.status, 201);
  const orderId = placed.body.data.order._id;

  const confirmRes = await request(app)
    .put(`/api/v1/orders/admin/${orderId}/status`)
    .set('Authorization', bearer(admin))
    .send({ status: 'confirmed' });
  assert.equal(confirmRes.status, 200);

  // Admin deletes order with no mandatory reason -> softDeleted in DB, hidden from admin list
  const delRes = await request(app)
    .delete(`/api/v1/orders/admin/${orderId}`)
    .set('Authorization', bearer(admin))
    .send({});
  assert.equal(delRes.status, 200, JSON.stringify(delRes.body));
  assert.equal(delRes.body.data.softDeleted, true);

  const inDb = await Order.findById(orderId).lean();
  assert.ok(inDb, 'Order record must remain preserved in MongoDB');
  assert.equal(inDb.softDeleted, true);

  const adminList = await request(app)
    .get('/api/v1/orders/admin/all')
    .set('Authorization', bearer(admin));
  assert.equal(adminList.status, 200);
  const listItems = Array.isArray(adminList.body.data)
    ? adminList.body.data
    : adminList.body.data?.orders || [];
  assert.equal(
    listItems.some((o) => String(o._id) === String(orderId)),
    false,
  );

  // Customer asks to speak with owner -> AI shares 01577361304
  const ownerChat = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId: 'visitor-owner-contact-01', message: 'owner er sathe kotha bolte chai' });
  assert.equal(ownerChat.status, 201, JSON.stringify(ownerChat.body));
  assert.match(ownerChat.body.data.replyMessage.text, /01577361304/);

  // Customer asks for advance payment (bKash/Nagad/Rocket) -> AI shares 01894277518
  const payChat = await request(app)
    .post('/api/v1/chat/message')
    .send({ visitorId: 'visitor-owner-contact-01', message: 'age payment korte chai, bkash nagad number den' });
  assert.equal(payChat.status, 201, JSON.stringify(payChat.body));
  assert.match(payChat.body.data.replyMessage.text, /01894277518/);

  // Cloudinary upload middleware compresses large PNG into lightweight WebP KB
  const sharp = require('sharp');
  const { optimizeImageBuffer } = require('../../src/utils/uploadMiddleware');
  const rawLargePng = await sharp({
    create: { width: 2400, height: 1600, channels: 3, background: { r: 128, g: 24, b: 48 } },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
  assert.ok(rawLargePng.length > 500 * 1024, 'Raw uncompressed PNG should be > 500 KB');
  const compressed = await optimizeImageBuffer(rawLargePng, { maxWidth: 1200, quality: 78 });
  assert.ok(compressed.length < 100 * 1024, `Expected compressed WebP < 100 KB, got ${compressed.length} bytes`);
});
