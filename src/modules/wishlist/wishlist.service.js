'use strict';

const { StatusCodes } = require('http-status-codes');
const Wishlist = require('./wishlist.model');
const Product = require('../product/product.model');
const ProductVariant = require('../variant/variant.model');
const cartService = require('../cart/cart.service');
const AppError = require('../../utils/AppError');

async function attachProductVariants(wishlist) {
  const plain = typeof wishlist.toObject === 'function' ? wishlist.toObject() : wishlist;
  const items = (plain.items || []).filter((item) => item.product && !item.product.isDeleted);
  const productIds = items.map((item) => item.product._id);

  if (productIds.length > 0) {
    const variants = await ProductVariant.find({ product: { $in: productIds }, isActive: true })
      .select('product size color colorCode price regularPrice stock sku isActive')
      .lean();
    const variantMap = new Map();
    for (const variant of variants) {
      const pid = String(variant.product);
      if (!variantMap.has(pid)) variantMap.set(pid, []);
      variantMap.get(pid).push(variant);
    }
    for (const item of items) {
      const list = variantMap.get(String(item.product._id)) || [];
      const totalStock = list.reduce((sum, v) => sum + Math.max(0, Number(v.stock || 0)), 0);
      item.product.variants = list;
      item.product.totalStock = totalStock;
      item.product.inStock = totalStock > 0;
    }
  }

  return { ...plain, items };
}

async function getWishlist(userId) {
  let wishlist = await Wishlist.findOne({ user: userId })
    .populate({
      path: 'items.product',
      select: 'name slug images basePrice status isDeleted averageRating brand',
      populate: { path: 'brand', select: 'name slug' },
    });
  if (!wishlist) {
    wishlist = await Wishlist.create({ user: userId, items: [] });
  }
  return attachProductVariants(wishlist);
}

async function addToWishlist(userId, productId) {
  const product = await Product.findOne({
    _id: productId,
    isDeleted: false,
    isActive: true,
    status: 'active',
  });
  if (!product) {
    throw new AppError('Product not found', StatusCodes.NOT_FOUND);
  }

  let wishlist = await Wishlist.findOne({ user: userId });
  if (!wishlist) {
    wishlist = await Wishlist.create({ user: userId, items: [] });
  }

  const exists = wishlist.items.some((item) => item.product.toString() === productId);
  if (!exists) {
    wishlist.items.push({ product: productId });
    await wishlist.save();
  }
  return wishlist;
}

async function removeFromWishlist(userId, productId) {
  const wishlist = await Wishlist.findOne({ user: userId });
  if (!wishlist) {
    throw new AppError('Wishlist not found', StatusCodes.NOT_FOUND);
  }
  wishlist.items = wishlist.items.filter((item) => item.product.toString() !== productId);
  await wishlist.save();
  return wishlist;
}

async function moveToCart(userId, productId, variantId, quantity) {
  const result = await cartService.addToCart(userId, null, {
    productId,
    variantId,
    quantity: quantity || 1,
  });
  await removeFromWishlist(userId, productId);
  return result;
}

async function clearWishlist(userId) {
  await Wishlist.findOneAndUpdate({ user: userId }, { items: [] });
}

module.exports = {
  getWishlist,
  addToWishlist,
  removeFromWishlist,
  moveToCart,
  clearWishlist,
};
