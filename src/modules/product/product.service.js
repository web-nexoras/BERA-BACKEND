'use strict';

const { StatusCodes } = require('http-status-codes');
const Product = require('./product.model');
const ProductVariant = require('../variant/variant.model');
const Category = require('../category/category.model');
const Brand = require('../brand/brand.model');
const Cart = require('../cart/cart.model');
const Order = require('../order/order.model');
const InventoryLog = require('../inventory/inventory.model');
const { get, set, del, delByPattern } = require('../../config/redis');
const { uploadImage, deleteImage } = require('../../config/cloudinary');
const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');
const { calculatePagination, getSkip, isValidObjectId } = require('../../utils/helpers');

const CACHE_TTL = env.REDIS_CACHE_TTL_PRODUCTS;
const FEATURED_TTL = env.REDIS_CACHE_TTL_FEATURED;
const BESTSELLERS_TTL = env.REDIS_CACHE_TTL_BESTSELLERS;

async function resolveCategoryFilter(categoryValue) {
  if (!categoryValue) return null;
  if (isValidObjectId(categoryValue)) return categoryValue;
  const found = await Category.findOne({ slug: String(categoryValue).toLowerCase() }).select('_id').lean();
  return found ? found._id : '__not_found__';
}

async function resolveBrandFilter(brandValue) {
  if (!brandValue) return null;
  if (isValidObjectId(brandValue)) return brandValue;
  const found = await Brand.findOne({ slug: String(brandValue).toLowerCase() }).select('_id').lean();
  return found ? found._id : '__not_found__';
}

function buildProductFilter(query, { includeAllStatuses = false } = {}) {
  const filter = { isDeleted: false };
  if (!includeAllStatuses) {
    filter.status = 'active';
    filter.isActive = true;
  } else if (query.status) {
    filter.status = query.status;
  }
  if (query.category) filter.category = query.category;
  if (query.brand) filter.brand = query.brand;
  if (query.isFeatured !== undefined) filter.isFeatured = query.isFeatured === true || query.isFeatured === 'true';
  if (query.isNewArrival !== undefined) filter.isNewArrival = query.isNewArrival === true || query.isNewArrival === 'true';
  if (query.isBestSeller !== undefined) filter.isBestSeller = query.isBestSeller === true || query.isBestSeller === 'true';
  if (query.search) filter.$text = { $search: query.search };
  return filter;
}

function buildSortOption(sort) {
  const map = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    price_asc: { basePrice: 1 },
    price_desc: { basePrice: -1 },
    popular: { totalSold: -1 },
    rating: { averageRating: -1 },
    name_asc: { name: 1 },
    name_desc: { name: -1 },
  };
  return map[sort] || { createdAt: -1 };
}

async function attachVariantsSummary(products) {
  if (!products.length) return [];
  const productIds = products.map((p) => p._id);
  const variantsSummary = await ProductVariant.find({ product: { $in: productIds }, isActive: true })
    .select('product size color price regularPrice stock sku isActive')
    .lean();

  const variantMap = {};
  variantsSummary.forEach((v) => {
    const pid = v.product.toString();
    if (!variantMap[pid]) variantMap[pid] = [];
    variantMap[pid].push(v);
  });

  return products.map((p) => {
    const list = variantMap[p._id.toString()] || [];
    const totalStock = list.reduce((sum, v) => sum + Math.max(0, Number(v.stock || 0)), 0);
    return {
      ...p,
      variants: list,
      totalStock,
      minPrice: list.length ? Math.min(...list.map((v) => v.price)) : p.basePrice,
      inStock: totalStock > 0,
    };
  });
}

async function getProducts(query = {}, { includeAllStatuses = false } = {}) {
  const page = parseInt(query.page) || 1;
  const limit = Math.min(parseInt(query.limit) || 12, 50);
  const skip = getSkip(page, limit);

  const [resolvedCategory, resolvedBrand] = await Promise.all([
    resolveCategoryFilter(query.category),
    resolveBrandFilter(query.brand),
  ]);
  if (resolvedCategory === '__not_found__' || resolvedBrand === '__not_found__') {
    return { products: [], pagination: calculatePagination(page, limit, 0) };
  }

  const normalizedQuery = {
    ...query,
    ...(resolvedCategory ? { category: resolvedCategory } : {}),
    ...(resolvedBrand ? { brand: resolvedBrand } : {}),
  };
  const filter = buildProductFilter(normalizedQuery, { includeAllStatuses });
  const sort = buildSortOption(query.sort);

  const priceRange = {};
  if (query.minPrice !== undefined) priceRange.$gte = Number(query.minPrice);
  if (query.maxPrice !== undefined) priceRange.$lte = Number(query.maxPrice);
  const hasPriceRange = Object.keys(priceRange).length > 0;
  const variantAttributeFilter = { isActive: true };
  if (query.size) variantAttributeFilter.size = query.size;
  if (query.color) variantAttributeFilter.color = query.color;
  const hasVariantAttributes = Boolean(query.size || query.color || query.inStock !== undefined);
  const variantFilter = { ...variantAttributeFilter };

  if (query.inStock === true || query.inStock === 'true') {
    variantFilter.stock = { $gt: 0 };
  } else if (query.inStock === false || query.inStock === 'false') {
    const collation = query.size || query.color ? { locale: 'en', strength: 2 } : undefined;
    let matchingAttributeVariants = ProductVariant.find(variantAttributeFilter);
    let stockedAttributeVariants = ProductVariant.find({ ...variantAttributeFilter, stock: { $gt: 0 } });
    if (collation) {
      matchingAttributeVariants = matchingAttributeVariants.collation(collation);
      stockedAttributeVariants = stockedAttributeVariants.collation(collation);
    }
    const [matchingIds, stockedIds] = await Promise.all([
      matchingAttributeVariants.distinct('product'),
      stockedAttributeVariants.distinct('product'),
    ]);
    const stockedIdSet = new Set(stockedIds.map(String));
    filter._id = { $in: matchingIds.filter((id) => !stockedIdSet.has(String(id))) };
    variantFilter.stock = 0;
  } else if (hasVariantAttributes) {
    let matchingVariants = ProductVariant.find(variantFilter);
    if (query.size || query.color) matchingVariants = matchingVariants.collation({ locale: 'en', strength: 2 });
    filter._id = { $in: await matchingVariants.distinct('product') };
  }
  if (hasPriceRange) {
    const variantPriceFilter = { ...variantFilter, price: priceRange };
    let matchingPriceVariants = ProductVariant.find(variantPriceFilter);
    if (query.size || query.color) matchingPriceVariants = matchingPriceVariants.collation({ locale: 'en', strength: 2 });
    const matchingPriceProductIds = await matchingPriceVariants.distinct('product');
    filter.$and = [
      ...(filter.$and || []),
      { $or: [{ basePrice: priceRange }, { _id: { $in: matchingPriceProductIds } }] },
    ];
  }

  const [products, total] = await Promise.all([
    Product.find(filter).populate('category', 'name slug').populate('brand', 'name logo').sort(sort).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ]);

  const enriched = await attachVariantsSummary(products);

  return { products: enriched, pagination: calculatePagination(page, limit, total) };
}
async function getProductById(idOrSlug, { includeAllStatuses = false } = {}) {
  const lookup = isValidObjectId(idOrSlug)
    ? { _id: idOrSlug }
    : { slug: String(idOrSlug).toLowerCase() };

  const cacheKey = `product:${idOrSlug}`;
  if (!includeAllStatuses) {
    const cached = await get(cacheKey);
    if (cached) {
      if (!cached.isDeleted && cached.status === 'active') return cached;
      await del(cacheKey);
    }
  }

  const queryFilter = {
    ...lookup,
    isDeleted: false,
    ...(includeAllStatuses ? {} : { status: 'active', isActive: true }),
  };

  const product = await Product.findOne(queryFilter)
    .populate('category', 'name slug')
    .populate('brand', 'name logo slug')
    .lean();

  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);

  const variantFilter = includeAllStatuses
    ? { product: product._id }
    : { product: product._id, isActive: true };
  const variants = await ProductVariant.find(variantFilter)
    .select('size color colorCode price regularPrice stock sku images isActive product')
    .lean();
  const totalStock = variants
    .filter((v) => v.isActive !== false)
    .reduce((sum, v) => sum + Math.max(0, Number(v.stock || 0)), 0);
  const result = { ...product, variants, totalStock, inStock: totalStock > 0 };

  if (!includeAllStatuses) {
    await set(cacheKey, result, CACHE_TTL);
  }
  return result;
}

async function getFeaturedProducts() {
  const cacheKey = 'products:featured';
  const cached = await get(cacheKey);
  if (cached) return cached;

  const products = await Product.find({ isDeleted: false, status: 'active', isActive: true, isFeatured: true })
    .populate('category', 'name slug').populate('brand', 'name logo').limit(12).lean();

  const enriched = await attachVariantsSummary(products);
  await set(cacheKey, enriched, FEATURED_TTL);
  return enriched;
}

async function getNewArrivals() {
  const cacheKey = 'products:new_arrivals';
  const cached = await get(cacheKey);
  if (cached) return cached;

  const products = await Product.find({ isDeleted: false, status: 'active', isActive: true, isNewArrival: true })
    .populate('category', 'name slug').sort({ createdAt: -1 }).limit(12).lean();

  const enriched = await attachVariantsSummary(products);
  await set(cacheKey, enriched, CACHE_TTL);
  return enriched;
}

async function getBestSellers() {
  const cacheKey = 'products:best_sellers';
  const cached = await get(cacheKey);
  if (cached) return cached;

  const products = await Product.find({ isDeleted: false, status: 'active', isActive: true, isBestSeller: true })
    .populate('category', 'name slug').sort({ totalSold: -1 }).limit(12).lean();

  const enriched = await attachVariantsSummary(products);
  await set(cacheKey, enriched, BESTSELLERS_TTL);
  return enriched;
}

async function getRelatedProducts(idOrSlug, limit = 8) {
  const lookup = isValidObjectId(idOrSlug)
    ? { _id: idOrSlug }
    : { slug: String(idOrSlug).toLowerCase() };
  const product = await Product.findOne({ ...lookup, isDeleted: false, status: 'active' }).select('category').lean();
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);

  return attachVariantsSummary(await Product.find({ category: product.category, _id: { $ne: product._id }, isDeleted: false, status: 'active', isActive: true })
    .populate('category', 'name slug')
    .populate('brand', 'name logo')
    .limit(limit)
    .lean());
}

async function createProduct(data) {
  const product = await Product.create(data);
  logger.info('Product created', { id: product._id, name: product.name });
  await delByPattern('products:*');
  return product;
}

async function updateProduct(id, data) {
  const product = await Product.findOne({ _id: id, isDeleted: false });
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);
  Object.assign(product, data);
  await product.save();
  logger.info('Product updated', { id });
  await Promise.all([del(`product:${id}`), del(`product:${product.slug}`), delByPattern('products:*')]);
  return product;
}

async function deleteProduct(id) {
  const product = await Product.findOneAndUpdate(
    { _id: id, isDeleted: false },
    { isDeleted: true, status: 'inactive' },
    { returnDocument: 'after' },
  );
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);
  await ProductVariant.updateMany({ product: id }, { $set: { isActive: false } });
  logger.info('Product soft-deleted', { id });
  await Promise.all([del(`product:${id}`), del(`product:${product.slug}`), delByPattern('products:*')]);
}

async function addVariants(productId, variants, adminId) {
  const product = await Product.findOne({ _id: productId, isDeleted: false });
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);

  const created = [];
  for (const v of variants) {
    const variant = await ProductVariant.create({ ...v, product: productId });
    await InventoryLog.create({
      product: productId,
      variant: variant._id,
      type: 'initial',
      quantity: variant.stock,
      previousStock: 0,
      newStock: variant.stock,
      reference: 'Initial stock',
      performedBy: adminId,
    });
    created.push(variant);
  }

  if (product.status === 'draft') { product.status = 'active'; await product.save(); }

  await Promise.all([del(`product:${productId}`), del(`product:${product.slug}`), delByPattern('products:*')]);
  return created;
}

async function updateVariant(productId, variantId, data) {
  const { stock: _ignoredStock, product: _ignoredProduct, ...allowedChanges } = data;
  const variant = await ProductVariant.findOneAndUpdate(
    { _id: variantId, product: productId },
    { $set: allowedChanges },
    { returnDocument: 'after', runValidators: true },
  );
  if (!variant) throw new AppError('Variant not found', StatusCodes.NOT_FOUND);
  await del(`product:${productId}`);
  return variant;
}

async function deleteVariant(productId, variantId) {
  const variant = await ProductVariant.findOne({ _id: variantId, product: productId });
  if (!variant) throw new AppError('Variant not found', StatusCodes.NOT_FOUND);
  const [inCart, inOrder] = await Promise.all([
    Cart.exists({ 'items.variant': variantId }),
    Order.exists({ 'items.variant': variantId }),
  ]);
  if (inCart || inOrder) {
    variant.isActive = false;
    await variant.save({ validateBeforeSave: true });
  } else {
    await ProductVariant.deleteOne({ _id: variantId, product: productId });
  }
  await del(`product:${productId}`);
}

async function uploadProductImages(productId, files) {
  const product = await Product.findOne({ _id: productId, isDeleted: false });
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);

  const uploadedImages = [];
  for (const file of files) {
    const result = await uploadImage(file.buffer, `bera/products/${productId}`);
    uploadedImages.push({
      url: result.url,
      publicId: result.publicId,
      isMain: product.images.length === 0 && uploadedImages.length === 0, // First image is main.
    });
  }

  product.images.push(...uploadedImages);
  await product.save();
  await Promise.all([del(`product:${productId}`), del(`product:${product.slug}`), delByPattern('products:*')]);
  return product.images;
}

async function deleteProductImage(productId, imageId) {
  const product = await Product.findOne({ _id: productId, isDeleted: false });
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);

  const imageIndex = product.images.findIndex((img) => img._id.toString() === imageId);
  if (imageIndex === -1) throw new AppError('Image not found', StatusCodes.NOT_FOUND);

  const image = product.images[imageIndex];
  if (image.publicId) await deleteImage(image.publicId);

  product.images.splice(imageIndex, 1);
  if (image.isMain && product.images.length > 0) product.images[0].isMain = true;

  await product.save();
  await Promise.all([del(`product:${productId}`), del(`product:${product.slug}`), delByPattern('products:*')]);
}

async function updateProductStatus(productId, status) {
  const product = await Product.findOneAndUpdate(
    { _id: productId, isDeleted: false },
    { $set: { status, isActive: status === 'active' } },
    { returnDocument: 'after', runValidators: true },
  );
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);
  await Promise.all([del(`product:${productId}`), del(`product:${product.slug}`), delByPattern('products:*')]);
  return product;
}

async function bulkDeleteProducts(ids) {
  const results = { deleted: [], failed: [] };
  for (const id of ids) {
    try {
      await deleteProduct(id);
      results.deleted.push(id);
    } catch (err) {
      results.failed.push({ id, message: err.message });
    }
  }
  await delByPattern('products:*');
  return results;
}

async function reorderProductImages(productId, imageIds, mainImageId) {
  const product = await Product.findOne({ _id: productId, isDeleted: false });
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);

  const byId = new Map(product.images.map((img) => [img._id.toString(), img]));
  const ordered = [];
  for (const id of imageIds) {
    const img = byId.get(String(id));
    if (img) {
      ordered.push(img);
      byId.delete(String(id));
    }
  }
  for (const remaining of byId.values()) {
    ordered.push(remaining);
  }
  if (!ordered.length) throw new AppError('No matching images found', StatusCodes.BAD_REQUEST);

  const resolvedMainId = mainImageId && ordered.some((i) => i._id.toString() === String(mainImageId))
    ? String(mainImageId)
    : ordered[0]._id.toString();

  ordered.forEach((img) => {
    img.isMain = img._id.toString() === resolvedMainId;
  });
  product.images = ordered;
  await product.save();
  await Promise.all([del(`product:${productId}`), del(`product:${product.slug}`), delByPattern('products:*')]);
  return product.images;
}

async function replaceProductImage(productId, imageId, file) {
  const product = await Product.findOne({ _id: productId, isDeleted: false });
  if (!product) throw new AppError('Product not found', StatusCodes.NOT_FOUND);

  const imageIndex = product.images.findIndex((img) => img._id.toString() === imageId);
  if (imageIndex === -1) throw new AppError('Image not found', StatusCodes.NOT_FOUND);

  const oldImage = product.images[imageIndex];
  const uploaded = await uploadImage(file.buffer, `bera/products/${productId}`);
  product.images[imageIndex] = {
    url: uploaded.url,
    publicId: uploaded.publicId,
    isMain: oldImage.isMain,
  };
  await product.save();
  if (oldImage.publicId) {
    try {
      await deleteImage(oldImage.publicId);
    } catch (err) {
      logger.warn('Failed deleting replaced product image from Cloudinary', { error: err.message, publicId: oldImage.publicId });
    }
  }
  await Promise.all([del(`product:${productId}`), del(`product:${product.slug}`), delByPattern('products:*')]);
  return product.images;
}

module.exports = {
  getProducts, getProductById, getFeaturedProducts, getNewArrivals, getBestSellers,
  getRelatedProducts, createProduct, updateProduct, deleteProduct,
  updateProductStatus, bulkDeleteProducts,
  addVariants, updateVariant, deleteVariant,
  uploadProductImages, deleteProductImage, reorderProductImages, replaceProductImage,
};
