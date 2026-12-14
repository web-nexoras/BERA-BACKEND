'use strict';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run demo seed when NODE_ENV=production.');
  process.exit(1);
}

const { connectDB, disconnectDB } = require('../src/config/db');
const User = require('../src/modules/auth/auth.model');
const Category = require('../src/modules/category/category.model');
const Brand = require('../src/modules/brand/brand.model');
const Product = require('../src/modules/product/product.model');
const ProductVariant = require('../src/modules/variant/variant.model');
const Order = require('../src/modules/order/order.model');
const Payment = require('../src/modules/payment/payment.model');
const Settings = require('../src/modules/admin/settings.model');

async function seedDemoData() {
  const adminEmail = 'berademo.admin@gmail.com';
  let admin = await User.findOne({ email: adminEmail }).select('+password');
  if (!admin) {
    admin = new User({
      name: 'Bera Atelier Admin',
      email: adminEmail,
      phone: '01711000001',
      bio: 'Lead winter knitwear merchandiser at BERA Fashion.',
      role: 'admin',
      isEmailVerified: true,
    });
    admin.password = 'Admin@123456';
    await admin.save();
  }

  const demoCustomers = [
    {
      name: 'Ayesha Siddiqua',
      email: 'ayesha.berademo@gmail.com',
      phone: '01711223344',
      bio: 'Winter cardigan & cashmere knit enthusiast.',
    },
    {
      name: 'Rafiul Islam',
      email: 'rafi.berademo@gmail.com',
      phone: '01811223344',
      bio: 'Prefers minimal high-neck winter essentials.',
    },
  ];

  const customers = [];
  for (const entry of demoCustomers) {
    let customer = await User.findOne({ email: entry.email }).select('+password');
    if (!customer) {
      customer = new User({
        ...entry,
        role: 'customer',
        isEmailVerified: true,
      });
      customer.password = 'Customer@123456';
      await customer.save();
    }
    customers.push(customer);
  }

  const categoryDefs = [
    { name: 'Ladies Sweaters', slug: 'ladies-sweaters', description: 'Tailored knit sweaters & winter cardigans' },
    { name: 'Cozy Sweatshirts', slug: 'cozy-sweatshirts', description: 'Heavyweight fleece & brushed cotton sweatshirts' },
    { name: "Men's High-Neck & Turtlenecks", slug: 'mens-high-neck-turtlenecks', description: 'Fine ribbed winter turtlenecks for men' },
  ];

  const categories = {};
  for (const cat of categoryDefs) {
    const doc = await Category.findOneAndUpdate(
      { slug: cat.slug },
      { $setOnInsert: { ...cat, isActive: true } },
      { upsert: true, returnDocument: 'after' },
    );
    categories[cat.slug] = doc;
  }

  const brand = await Brand.findOneAndUpdate(
    { slug: 'bera-atelier' },
    { $setOnInsert: { name: 'BERA Atelier', slug: 'bera-atelier', isActive: true } },
    { upsert: true, returnDocument: 'after' },
  );

  const demoProducts = [
    {
      name: 'Crimson Cable-Knit Ladies Sweater',
      slug: 'crimson-cable-knit-ladies-sweater',
      sku: 'DEMO-LAD-001',
      category: categories['ladies-sweaters']._id,
      brand: brand._id,
      basePrice: 2450,
      shortDescription: 'Soft merino-blend cable knit winter sweater in rich crimson.',
      description: 'Hand-finished winter cable-knit sweater crafted for breathable warmth and effortless layering across chilly Dhaka evenings.',
      status: 'active',
      isActive: true,
      isFeatured: true,
      isNewArrival: true,
      images: [
        {
          url: 'https://images.unsplash.com/photo-1576566588028-4147f3842f27?auto=format&fit=crop&w=900&q=80',
          publicId: 'demo/crimson-cable-knit',
          isMain: true,
        },
      ],
      variant: { size: 'M', color: 'Crimson', colorCode: '#800000', sku: 'DEMO-LAD-001-M', price: 2450, regularPrice: 2850, stock: 18 },
    },
    {
      name: 'Oatmeal Fleece Cozy Sweatshirt',
      slug: 'oatmeal-fleece-cozy-sweatshirt',
      sku: 'DEMO-SWT-002',
      category: categories['cozy-sweatshirts']._id,
      brand: brand._id,
      basePrice: 1890,
      shortDescription: 'Relaxed heavyweight brushed-fleece winter sweatshirt.',
      description: '360 GSM brushed interior fleece sweatshirt engineered with dropped shoulders and ribbed cuffs for everyday winter comfort.',
      status: 'active',
      isActive: true,
      isFeatured: true,
      isBestSeller: true,
      images: [
        {
          url: 'https://images.unsplash.com/photo-1556905055-8f358a7a47b2?auto=format&fit=crop&w=900&q=80',
          publicId: 'demo/oatmeal-fleece',
          isMain: true,
        },
      ],
      variant: { size: 'L', color: 'Oatmeal', colorCode: '#DDD4C6', sku: 'DEMO-SWT-002-L', price: 1890, regularPrice: 2200, stock: 24 },
    },
    {
      name: 'Obsidian Merino Men Turtleneck',
      slug: 'obsidian-merino-men-turtleneck',
      sku: 'DEMO-MEN-003',
      category: categories['mens-high-neck-turtlenecks']._id,
      brand: brand._id,
      basePrice: 2650,
      shortDescription: 'Fine-gauge rib-knit turtleneck designed for clean layering.',
      description: 'Tailored slim-fit men turtleneck knitted from ultra-soft combed yarns that hold shape under coats and blazers.',
      status: 'active',
      isActive: true,
      isNewArrival: true,
      images: [
        {
          url: 'https://images.unsplash.com/photo-1618354691373-d851c5c3a990?auto=format&fit=crop&w=900&q=80',
          publicId: 'demo/obsidian-turtleneck',
          isMain: true,
        },
      ],
      variant: { size: 'L', color: 'Obsidian', colorCode: '#18181B', sku: 'DEMO-MEN-003-L', price: 2650, regularPrice: 2950, stock: 14 },
    },
    {
      name: 'Ivory Cashmere-Touch Cardigan',
      slug: 'ivory-cashmere-touch-cardigan',
      sku: 'DEMO-LAD-004',
      category: categories['ladies-sweaters']._id,
      brand: brand._id,
      basePrice: 2990,
      shortDescription: 'Gold-button winter cardigan in warm ivory knit.',
      description: 'Elevated button-front winter cardigan featuring heirloom gold hardware and plush brushed yarn.',
      status: 'draft',
      isActive: false,
      images: [
        {
          url: 'https://images.unsplash.com/photo-1434389677669-e08b4cac3105?auto=format&fit=crop&w=900&q=80',
          publicId: 'demo/ivory-cardigan',
          isMain: true,
        },
      ],
      variant: { size: 'S', color: 'Ivory', colorCode: '#F8F4EC', sku: 'DEMO-LAD-004-S', price: 2990, regularPrice: 3400, stock: 9 },
    },
  ];

  const createdProducts = [];
  for (const item of demoProducts) {
    const { variant, ...prodData } = item;
    let product = await Product.findOne({ sku: prodData.sku });
    if (!product) {
      product = await Product.create(prodData);
    }
    let varDoc = await ProductVariant.findOne({ sku: variant.sku });
    if (!varDoc) {
      varDoc = await ProductVariant.create({ ...variant, product: product._id });
    }
    createdProducts.push({ product, variant: varDoc });
  }

  await Settings.findOneAndUpdate(
    {},
    {
      $setOnInsert: {
        storeName: 'BERA Fashion Atelier',
        storeEmail: 'support@berafashion.test',
        storePhone: '+8801711000000',
        storeAddress: 'Banani, Dhaka 1213',
        currency: 'BDT',
        deliveryChargeInsideDhaka: 80,
        deliveryChargeOutsideDhaka: 150,
        codEnabled: true,
        sslcommerzEnabled: false,
      },
    },
    { upsert: true, returnDocument: 'after' },
  );

  const firstItem = createdProducts[0];
  const existingOrder = await Order.findOne({ orderNumber: 'BERA-DEMO-1001' });
  if (!existingOrder && firstItem) {
    const order = await Order.create({
      orderNumber: 'BERA-DEMO-1001',
      user: customers[0]._id,
      items: [
        {
          product: firstItem.product._id,
          variant: firstItem.variant._id,
          name: firstItem.product.name,
          image: firstItem.product.images[0]?.url,
          size: firstItem.variant.size,
          color: firstItem.variant.color,
          sku: firstItem.variant.sku,
          price: firstItem.variant.price,
          quantity: 1,
          totalPrice: firstItem.variant.price,
        },
      ],
      shippingAddress: {
        recipientName: customers[0].name,
        phone: customers[0].phone,
        addressLine1: 'House 18, Road 7, Banani',
        city: 'Dhaka',
        district: 'Dhaka',
        division: 'Dhaka',
        postalCode: '1213',
      },
      paymentMethod: 'cod',
      paymentStatus: 'cod_pending',
      orderStatus: 'confirmed',
      isSeen: true,
      seenAt: new Date(),
      pricing: {
        subtotal: firstItem.variant.price,
        discountAmount: 0,
        shippingCharge: 60,
        total: firstItem.variant.price + 60,
      },
    });
    await Payment.create({
      order: order._id,
      user: customers[0]._id,
      method: 'cod',
      amount: order.pricing.total,
      status: 'pending',
    });
  }

  return { admin, customers, products: createdProducts };
}

if (require.main === module) {
  let connected = false;
  connectDB()
    .then(async () => {
      connected = true;
      const summary = await seedDemoData();
      console.log(
        `Seeded demo dataset: 1 admin, ${summary.customers.length} customers, ${summary.products.length} products.`,
      );
    })
    .catch((err) => {
      console.error('Demo seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      if (connected) await disconnectDB();
    });
}

module.exports = { seedDemoData };
