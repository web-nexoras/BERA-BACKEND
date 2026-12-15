'use strict';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1/test';
process.env.JWT_ACCESS_SECRET = 'integration-test-access-secret-0123456789';
process.env.JWT_REFRESH_SECRET = 'integration-test-refresh-secret-0123456789';
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-key';
process.env.CLOUDINARY_API_SECRET = 'test-secret';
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
const { Writable } = require('node:stream');
const { before, beforeEach, after, test } = require('node:test');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const cloudinaryConfig = require('../../src/config/cloudinary');
const uploadedAssets = [];
const deletedPublicIds = [];

cloudinaryConfig.cloudinary.uploader.upload_stream = (options, cb) => {
  const id = `mock/${options.folder || 'uploads'}/${uploadedAssets.length + 1}`;
  uploadedAssets.push(id);
  return new Writable({
    write(_chunk, _enc, next) {
      next();
    },
    final(next) {
      cb(null, {
        secure_url: `https://res.cloudinary.com/test-cloud/image/upload/${id}.webp`,
        public_id: id,
      });
      next();
    },
  });
};

cloudinaryConfig.cloudinary.uploader.destroy = async (publicId) => {
  deletedPublicIds.push(publicId);
  return { result: 'ok' };
};

const env = require('../../src/config/env');
const app = require('../../src/app');
const User = require('../../src/modules/auth/auth.model');
const Category = require('../../src/modules/category/category.model');
const Product = require('../../src/modules/product/product.model');
const Brand = require('../../src/modules/brand/brand.model');
const ProductVariant = require('../../src/modules/variant/variant.model');
const Order = require('../../src/modules/order/order.model');
const redis = require('../../src/config/redis');

let replSet;

function signToken(user) {
  return jwt.sign({ id: user._id.toString(), role: user.role }, env.JWT_ACCESS_SECRET, {
    expiresIn: '1h',
  });
}

before(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
});

beforeEach(async () => {
  uploadedAssets.length = 0;
  deletedPublicIds.length = 0;
  await Promise.all(
    Object.values(mongoose.connection.collections).map((col) => col.deleteMany({})),
  );
});

after(async () => {
  if (redis.redisClient) redis.redisClient.disconnect();
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

test('profile APIs: bio update, avatar upload/replace/delete, oversize/type rejection, and password change', async () => {
  const user = new User({
    name: 'Nadia Rahman',
    email: 'nadia@gmail.com',
    phone: '01712345678',
    role: 'customer',
    isEmailVerified: true,
  });
  user.password = 'Pass@1234';
  await user.save();
  const token = signToken(user);

  // Update profile.
  const profileRes = await request(app)
    .put('/api/v1/users/profile')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Nadia Chowdhury', bio: 'Loves cable knit sweaters.' });
  assert.equal(profileRes.status, 200);
  assert.equal(profileRes.body.data.name, 'Nadia Chowdhury');
  assert.equal(profileRes.body.data.bio, 'Loves cable knit sweaters.');

  // Reject invalid file type.
  const badMimeRes = await request(app)
    .post('/api/v1/users/profile/avatar')
    .set('Authorization', `Bearer ${token}`)
    .attach('avatar', Buffer.from('not-an-image'), {
      filename: 'notes.txt',
      contentType: 'text/plain',
    });
  assert.equal(badMimeRes.status, 400);

  // Reject oversized avatar.
  const bigRes = await request(app)
    .post('/api/v1/users/profile/avatar')
    .set('Authorization', `Bearer ${token}`)
    .attach('avatar', Buffer.alloc(2 * 1024 * 1024 + 256, 1), {
      filename: 'huge.jpg',
      contentType: 'image/jpeg',
    });
  assert.equal(bigRes.status, 400);

  // Upload avatar.
  const avatar1Res = await request(app)
    .post('/api/v1/users/profile/avatar')
    .set('Authorization', `Bearer ${token}`)
    .attach('avatar', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), {
      filename: 'avatar1.jpg',
      contentType: 'image/jpeg',
    });
  assert.equal(avatar1Res.status, 200);
  assert.match(avatar1Res.body.data.avatar, /https:\/\/res\.cloudinary\.com/);
  const firstAsset = uploadedAssets[0];

  // Replace avatar.
  const avatar2Res = await request(app)
    .post('/api/v1/users/profile/avatar')
    .set('Authorization', `Bearer ${token}`)
    .attach('avatar', Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
      filename: 'avatar2.png',
      contentType: 'image/png',
    });
  assert.equal(avatar2Res.status, 200);
  assert.ok(deletedPublicIds.includes(firstAsset));
  const secondAsset = uploadedAssets[1];

  // Delete avatar.
  const delAvatarRes = await request(app)
    .delete('/api/v1/users/profile/avatar')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(delAvatarRes.status, 200);
  assert.equal(delAvatarRes.body.data.avatar, null);
  assert.ok(deletedPublicIds.includes(secondAsset));

  // Verify current password.
  const wrongPwRes = await request(app)
    .put('/api/v1/auth/change-password')
    .set('Authorization', `Bearer ${token}`)
    .send({ currentPassword: 'Wrong@999', newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' });
  assert.equal(wrongPwRes.status, 401);

  const changePwRes = await request(app)
    .put('/api/v1/auth/change-password')
    .set('Authorization', `Bearer ${token}`)
    .send({ currentPassword: 'Pass@1234', newPassword: 'NewPass@123', confirmPassword: 'NewPass@123' });
  assert.equal(changePwRes.status, 200);
});

test('product APIs: validation errors, no forced 0 defaults, multi-image reorder/replace, status toggle, bulk delete, and tenant isolation', async () => {
  const admin = new User({
    name: 'Admin User',
    email: 'admin@gmail.com',
    role: 'admin',
    isEmailVerified: true,
  });
  admin.password = 'Admin@1234';
  await admin.save();

  const customerA = new User({
    name: 'Customer A',
    email: 'a@gmail.com',
    role: 'customer',
    isEmailVerified: true,
  });
  customerA.password = 'Pass@1234';
  await customerA.save();

  const customerB = new User({
    name: 'Customer B',
    email: 'b@gmail.com',
    role: 'customer',
    isEmailVerified: true,
  });
  customerB.password = 'Pass@1234';
  await customerB.save();

  const adminToken = signToken(admin);
  const tokenA = signToken(customerA);
  const tokenB = signToken(customerB);

  const category = await Category.create({ name: 'Ladies Sweaters', slug: 'ladies-sweaters' });

  // Restrict product creation.
  const unauthRes = await request(app)
    .post('/api/v1/products')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ name: 'Test', description: 'At least 10 chars', sku: 'NO-AUTH', category: category._id, basePrice: 1200 });
  assert.equal(unauthRes.status, 403);

  // Reject empty base price.
  const emptyPriceRes = await request(app)
    .post('/api/v1/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Cashmere Scarf', description: 'Warm winter wrap garment.', sku: 'SCARF-01', category: category._id, basePrice: '' });
  assert.equal(emptyPriceRes.status, 400);
  assert.ok(emptyPriceRes.body.errors.some((e) => e.field === 'basePrice'));

  // Create products.
  const p1Res = await request(app)
    .post('/api/v1/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      name: 'Maroon Ribbed Sweater',
      description: 'Fine winter knitwear with gold accents and soft lining.',
      sku: 'TEST-WIN-01',
      category: category._id,
      basePrice: 2250,
      status: 'draft',
    });
  assert.equal(p1Res.status, 201);
  const p1Id = p1Res.body.data._id;

  const p2Res = await request(app)
    .post('/api/v1/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      name: 'Charcoal Turtleneck',
      description: 'Heavyweight winter high-neck pullover.',
      sku: 'TEST-WIN-02',
      category: category._id,
      basePrice: 1950,
      status: 'active',
    });
  assert.equal(p2Res.status, 201);
  const p2Id = p2Res.body.data._id;

  // Keep optional variant fields unset.
  const varRes = await request(app)
    .post(`/api/v1/products/${p1Id}/variants`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      variants: [{ sku: 'TEST-WIN-01-M', size: 'M', color: 'Maroon', price: 2250, regularPrice: 2500, stock: 12 }],
    });
  assert.equal(varRes.status, 201);
  const savedVar = await ProductVariant.findById(varRes.body.data[0]._id).lean();
  assert.equal(savedVar.costPrice, undefined);
  assert.equal(savedVar.weight, undefined);

  const variantUpdate = await request(app)
    .put(`/api/v1/products/${p1Id}/variants/${savedVar._id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ price: 2100, regularPrice: 2400, color: 'Navy Blue', colorCode: '#1B2A4A' });
  assert.equal(variantUpdate.status, 200, JSON.stringify(variantUpdate.body));
  assert.equal(variantUpdate.body.data.price, 2100);
  assert.equal(variantUpdate.body.data.regularPrice, 2400);
  assert.equal(variantUpdate.body.data.color, 'Navy Blue');
  assert.equal(variantUpdate.body.data.stock, 12, 'variant detail edits must leave inventory stock unchanged');

  // Manage product images.
  const imgUpload = await request(app)
    .post(`/api/v1/products/${p1Id}/images`)
    .set('Authorization', `Bearer ${adminToken}`)
    .attach('images', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), { filename: 'one.jpg', contentType: 'image/jpeg' })
    .attach('images', Buffer.from([0x89, 0x50, 0x4e, 0x47]), { filename: 'two.png', contentType: 'image/png' });
  assert.equal(imgUpload.status, 200);
  assert.equal(imgUpload.body.data.length, 2);
  const [img1, img2] = imgUpload.body.data;

  const reorderRes = await request(app)
    .put(`/api/v1/products/${p1Id}/images/reorder`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ imageIds: [img2._id, img1._id], mainImageId: img2._id });
  assert.equal(reorderRes.status, 200);
  assert.equal(reorderRes.body.data[0]._id, img2._id);
  assert.equal(reorderRes.body.data[0].isMain, true);

  const replaceRes = await request(app)
    .put(`/api/v1/products/${p1Id}/images/${img1._id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .attach('image', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), { filename: 'replacement.jpg', contentType: 'image/jpeg' });
  assert.equal(replaceRes.status, 200);
  assert.ok(deletedPublicIds.includes(img1.publicId));

  // Toggle product status.
  const statusRes = await request(app)
    .patch(`/api/v1/products/${p1Id}/status`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ status: 'active' });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.data.status, 'active');

  // Bulk delete products.
  const bulkRes = await request(app)
    .post('/api/v1/products/bulk-delete')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ ids: [p1Id, p2Id] });
  assert.equal(bulkRes.status, 200);
  assert.equal(bulkRes.body.data.deleted.length, 2);
  assert.equal(await Product.countDocuments({ _id: { $in: [p1Id, p2Id] }, isDeleted: false }), 0);

  // Enforce customer isolation.
  const orderA = await Order.create({
    orderNumber: 'ORD-ISO-1',
    user: customerA._id,
    items: [
      {
        product: p1Id,
        variant: savedVar._id,
        name: 'Test Item',
        size: 'M',
        color: 'Maroon',
        sku: 'TEST-WIN-01-M',
        price: 2250,
        quantity: 1,
        totalPrice: 2250,
      },
    ],
    shippingAddress: {
      recipientName: 'Customer A',
      phone: '01711111111',
      addressLine1: 'Banani Road 7',
      city: 'Dhaka',
      district: 'Dhaka',
      division: 'Dhaka',
      postalCode: '1213',
    },
    paymentMethod: 'cod',
    pricing: { subtotal: 2250, shippingCharge: 60, total: 2310 },
  });
  const isoRes = await request(app)
    .get(`/api/v1/orders/${orderA._id}`)
    .set('Authorization', `Bearer ${tokenB}`);
  assert.ok([403, 404].includes(isoRes.status));
});

test('category and brand image upload/replace/delete APIs', async () => {
  const admin = new User({
    name: 'Admin User',
    email: 'catadmin@gmail.com',
    role: 'admin',
    isEmailVerified: true,
  });
  admin.password = 'Admin@1234';
  await admin.save();
  const adminToken = signToken(admin);

  const catRes = await request(app)
    .post('/api/v1/categories')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Winter Cardigans', description: 'Soft warm cardigans' });
  assert.equal(catRes.status, 201);
  const catId = catRes.body.data._id;

  const catImgRes = await request(app)
    .post(`/api/v1/categories/${catId}/image`)
    .set('Authorization', `Bearer ${adminToken}`)
    .attach('image', Buffer.from([0x89, 0x50, 0x4e, 0x47]), { filename: 'cat.png', contentType: 'image/png' });
  assert.equal(catImgRes.status, 200);
  assert.match(catImgRes.body.data.image, /https:\/\/res\.cloudinary\.com/);

  const delCatImgRes = await request(app)
    .delete(`/api/v1/categories/${catId}/image`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(delCatImgRes.status, 200);
  assert.equal(delCatImgRes.body.data.image, '');

  const brandRes = await request(app)
    .post('/api/v1/brands')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Bera Heritage' });
  assert.equal(brandRes.status, 201);
  const brandId = brandRes.body.data._id;

  const brandLogoRes = await request(app)
    .post(`/api/v1/brands/${brandId}/logo`)
    .set('Authorization', `Bearer ${adminToken}`)
    .attach('logo', Buffer.from([0x89, 0x50, 0x4e, 0x47]), { filename: 'logo.png', contentType: 'image/png' });
  assert.equal(brandLogoRes.status, 200);
  assert.match(brandLogoRes.body.data.logo, /https:\/\/res\.cloudinary\.com/);
});
