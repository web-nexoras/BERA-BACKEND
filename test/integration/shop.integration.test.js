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
const { before, beforeEach, after, test } = require('node:test');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const axios = require('axios');
const nodemailer = require('nodemailer');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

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
  return User.create({ name: `Test User ${suffix}`, email: `integration-${suffix}@example.test`, password: 'Password123!', role, isEmailVerified: true });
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

test('checkout creates COD and SSLCommerz orders with mocked gateway HTTP', async () => {
  const user = await makeUser();
  const { product, variant } = await makeCatalog({ price: 100, stock: 10 });
  await putCart({ user, product, variant, quantity: 2 });
  const cod = await checkoutAs(user, 'cod');
  assert.equal(cod.status, 201, JSON.stringify(cod.body));
  assert.equal(cod.body.data.order.paymentMethod, 'cod');
  assert.equal(cod.body.data.order.orderStatus, 'confirmed');
  assert.equal((await ProductVariant.findById(variant._id)).stock, 8);

  await putCart({ user, product, variant });
  const online = await checkoutAs(user, 'sslcommerz');
  assert.equal(online.status, 201, JSON.stringify(online.body));
  assert.equal(online.body.data.order.paymentMethod, 'sslcommerz');
  assert.equal(online.body.data.paymentUrl, 'https://gateway.test/session');
  assert.match(online.body.data.payment.transactionId, /^NF-/);
  assert.equal((await ProductVariant.findById(variant._id)).stock, 7);
});

test('payment callback rejects a val_id replay against another transaction', async () => {
  const user = await makeUser();
  const { product, variant } = await makeCatalog({ price: 50, stock: 10 });
  await putCart({ user, product, variant });
  const firstResponse = await checkoutAs(user, 'sslcommerz');
  assert.equal(firstResponse.status, 201, JSON.stringify(firstResponse.body));
  const firstPayment = await Payment.findOne({ order: firstResponse.body.data.order._id });
  await putCart({ user, product, variant });
  const secondResponse = await checkoutAs(user, 'sslcommerz');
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
  assert.equal((await Order.findById(secondResponse.body.data.order._id)).paymentStatus, 'pending');
});

test('failed SSLCommerz payment cleanup releases reserved stock', async () => {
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
  const expiredOrder = await Order.findOne({ _id: orderId, orderStatus: 'pending', paymentMethod: 'sslcommerz', paymentStatus: { $in: ['pending', 'failed'] }, createdAt: { $lt: new Date(Date.now() - env.UNPAID_ORDER_CANCEL_MINUTES * 60 * 1000) } });
  assert.ok(expiredOrder, `Expected failed order to match cleanup filter: ${JSON.stringify(await Order.findById(orderId).lean())}`);
  await runOrderCleanup();
  assert.equal((await ProductVariant.findById(variant._id)).stock, 5);
  assert.equal((await Order.findById(orderId)).orderStatus, 'cancelled');
  assert.equal((await Payment.findById(payment._id)).status, 'failed');
  assert.equal(await InventoryLog.countDocuments({ reference: failResult.order.orderNumber, type: 'return', quantity: 2 }), 1);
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
  assert.equal(tracked.body.data.status, 'confirmed');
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

test('SSLCommerz retry initiation and POST/GET callbacks preserve frontend origin and orderId', async () => {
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

    // Customer retries payment after earlier failure.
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
  }
});

test('payment security rejects raw card data, verifies IPN webhook (valid/forged/wrong-amount/replay), and stores only masked data', async () => {
  const user = await makeUser();
  const { product, variant } = await makeCatalog({ price: 500, stock: 10 });
  await putCart({ user, product, variant, quantity: 2 });

  // Security rule: reject raw card fields submitted to checkout or payment init.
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

  // Valid checkout with card channel label + idempotency key (zero raw card fields).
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

  // Forged IPN signature must NOT mark order paid.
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
  assert.equal((await Order.findById(orderId)).paymentStatus, 'pending');

  // Re-initiate idempotency check (same key reuses existing session URL).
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

  // Wrong amount from gateway validation must be rejected and NOT mark paid.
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

  // Re-initiate & send valid signed IPN + valid gateway amount -> marked Paid with only masked card metadata.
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

  // Idempotent duplicate IPN webhook on already-completed payment returns already_completed cleanly.
  const replaySameIpn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send(signedIpn({ tranId: freshTranId, valId: 'VAL-VALID-4242', amount: freshPayment.amount }));
  assert.equal(replaySameIpn.status, 200);
  assert.equal(replaySameIpn.body.data.verified, true);
  assert.equal(replaySameIpn.body.data.reason, 'already_completed');
});

test('admin unseen-order count, mark-seen, mark-all-seen, shared visibility across admins, and role permissions', async () => {
  const admin1 = await makeUser('admin');
  const admin2 = await makeUser('admin');
  const customer = await makeUser('customer');
  const { product, variant } = await makeCatalog({ price: 300, stock: 10 });

  // Customer must be blocked with 403; unauthenticated with 401.
  const unauthRes = await request(app).get('/api/admin/orders/unseen-count');
  assert.equal(unauthRes.status, 401);
  const customerRes = await request(app)
    .get('/api/admin/orders/unseen-count')
    .set('Authorization', bearer(customer));
  assert.equal(customerRes.status, 403);

  // Initially 0 unseen orders.
  const count0 = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin1));
  assert.equal(count0.status, 200);
  assert.equal(count0.body.data.unseenCount, 0);

  // Place 2 orders -> unseen count becomes 2.
  await putCart({ user: customer, product, variant });
  const order1Res = await checkoutAs(customer, 'cod');
  assert.equal(order1Res.status, 201);
  assert.equal(order1Res.body.data.order.isSeen, false);

  const count1 = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin1));
  assert.equal(count1.body.data.unseenCount, 1);

  await putCart({ user: customer, product, variant });
  const order2Res = await checkoutAs(customer, 'cod');
  assert.equal(order2Res.status, 201);

  // Listing orders as admin must NOT mark them seen.
  const listRes = await request(app).get('/api/v1/orders/admin/all').set('Authorization', bearer(admin1));
  assert.equal(listRes.status, 200);
  const countAfterList = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin2));
  assert.equal(countAfterList.body.data.unseenCount, 2);

  // Customer cannot mark order seen.
  const customerSeenAttempt = await request(app)
    .patch(`/api/admin/orders/${order1Res.body.data.order._id}/seen`)
    .set('Authorization', bearer(customer));
  assert.equal(customerSeenAttempt.status, 403);

  // Admin 1 opens order 1 -> seen by any admin updates shared state (Admin 2 also sees count = 1).
  const seenOneRes = await request(app)
    .patch(`/api/admin/orders/${order1Res.body.data.order._id}/seen`)
    .set('Authorization', bearer(admin1));
  assert.equal(seenOneRes.status, 200);
  assert.equal(seenOneRes.body.data.order.isSeen, true);
  assert.equal(String(seenOneRes.body.data.order.seenBy), String(admin1._id));
  assert.equal(seenOneRes.body.data.unseenCount, 1);

  const countForAdmin2 = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin2));
  assert.equal(countForAdmin2.body.data.unseenCount, 1);

  // Mark all as seen -> unseen count returns to 0.
  const markAllRes = await request(app)
    .patch('/api/admin/orders/mark-all-seen')
    .set('Authorization', bearer(admin2));
  assert.equal(markAllRes.status, 200);
  assert.equal(markAllRes.body.data.unseenCount, 0);

  const countAfterAll = await request(app).get('/api/admin/orders/unseen-count').set('Authorization', bearer(admin1));
  assert.equal(countAfterAll.body.data.unseenCount, 0);
});
