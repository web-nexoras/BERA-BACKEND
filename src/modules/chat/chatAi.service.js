'use strict';

const axios = require('axios');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const Product = require('../product/product.model');
const ProductVariant = require('../variant/variant.model');
const Settings = require('../admin/settings.model');
const orderService = require('../order/order.service');

const CRITICAL_KEYWORDS_RE =
  /(refund|damaged|broken|defective|wrong item|wrong product|missing item|complaint|dispute|chargeback|fraud|scam|speak to (a )?(human|admin|manager|owner)|real person|talk to support|রিফান্ড|নষ্ট|ছেঁড়া|ভুল প্রোডাক্ট|অভিযোগ|অ্যাডমিনের সাথে|মানুষের সাথে)/i;

const ORDER_GUIDE_KEYWORDS_RE =
  /(how to order|how do i order|order korbo|kivabe order|ki vabe order|place (an )?order|buy now|order korte|অর্ডার করব|কিভাবে অর্ডার|কীভাবে অর্ডার|অর্ডার করতে)/i;

const DELIVERY_POLICY_KEYWORDS_RE =
  /(delivery|shipping|charge|dhaka|courier|return|exchange|payment|cod|cash on delivery|bkash|nagad|rocket|ডেলিভারি|চার্জ|রিটার্ন|পেমেন্ট)/i;

const OFF_TOPIC_KEYWORDS_RE =
  /(write (me )?(code|python|javascript|essay|poem)|solve this math|weather today|who is the president|prime minister|cricket score|football match|recipe for|tell me a joke)/i;

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function serializeProductForAi(product, variants) {
  const activeVariants = variants.filter((v) => v.isActive !== false);
  const totalStock = activeVariants.reduce((sum, v) => sum + Math.max(0, Number(v.stock || 0)), 0);
  const colors = Array.from(new Set(activeVariants.map((v) => v.color).filter(Boolean)));
  const sizes = Array.from(new Set(activeVariants.map((v) => v.size).filter(Boolean)));
  const minPrice = activeVariants.length
    ? Math.min(...activeVariants.map((v) => Number(v.price ?? product.basePrice ?? 0)))
    : Number(product.basePrice ?? 0);
  const mainImg = product.images?.find((img) => img.isMain)?.url || product.images?.[0]?.url || '';

  return {
    productId: String(product._id),
    name: product.name,
    slug: product.slug,
    sku: product.sku,
    category: product.category?.name || '',
    brand: product.brand?.name || 'BERA',
    price: minPrice,
    totalStock,
    inStock: totalStock > 0,
    colors,
    sizes,
    image: mainImg,
    variants: activeVariants.map((v) => ({
      sku: v.sku,
      color: v.color || 'Default',
      size: v.size || 'Free',
      price: Number(v.price ?? minPrice),
      stock: Math.max(0, Number(v.stock || 0)),
      inStock: Number(v.stock || 0) > 0,
    })),
  };
}

async function searchCatalogProducts({ query = '', color = '', size = '', inStockOnly = false, limit = 6 } = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 6), 12);
  const cleanQuery = String(query || '').trim();
  const cleanColor = String(color || '').trim();
  const cleanSize = String(size || '').trim();

  const filter = { isDeleted: false, isActive: true, status: 'active' };
  let products = [];

  if (cleanQuery) {
    const terms = cleanQuery
      .split(/\s+/)
      .map((t) => t.replace(/[^\p{L}\p{N}-]/gu, ''))
      .filter((t) => t.length >= 2)
      .slice(0, 5);

    if (terms.length > 0) {
      const regexes = terms.map((t) => new RegExp(escapeRegex(t), 'i'));
      const matchedVariants = await ProductVariant.find({
        isActive: true,
        $or: [{ color: { $in: regexes } }, { size: { $in: regexes } }, { sku: { $in: regexes } }],
      })
        .select('product')
        .lean();
      const variantProductIds = matchedVariants.map((v) => v.product);

      products = await Product.find({
        ...filter,
        $or: [
          { name: { $in: regexes } },
          { slug: { $in: regexes } },
          { sku: { $in: regexes } },
          { description: { $in: regexes } },
          { tags: { $in: regexes } },
          ...(variantProductIds.length ? [{ _id: { $in: variantProductIds } }] : []),
        ],
      })
        .populate('category', 'name slug')
        .populate('brand', 'name slug')
        .limit(safeLimit)
        .lean();
    }
  }

  if (products.length === 0) {
    products = await Product.find(filter)
      .populate('category', 'name slug')
      .populate('brand', 'name slug')
      .sort({ isFeatured: -1, createdAt: -1 })
      .limit(safeLimit)
      .lean();
  }

  if (!products.length) return [];

  const productIds = products.map((p) => p._id);
  const allVariants = await ProductVariant.find({ product: { $in: productIds }, isActive: true })
    .select('product sku color size price stock isActive')
    .lean();

  const byProduct = new Map();
  for (const v of allVariants) {
    const pid = String(v.product);
    if (!byProduct.has(pid)) byProduct.set(pid, []);
    byProduct.get(pid).push(v);
  }

  let results = products.map((p) => serializeProductForAi(p, byProduct.get(String(p._id)) || []));

  if (cleanColor) {
    const colorRe = new RegExp(escapeRegex(cleanColor), 'i');
    const colorFiltered = results.filter((p) => p.colors.some((c) => colorRe.test(c)));
    if (colorFiltered.length > 0) results = colorFiltered;
  }

  if (cleanSize) {
    const sizeRe = new RegExp(`^${escapeRegex(cleanSize)}$`, 'i');
    const sizeFiltered = results.filter((p) => p.sizes.some((s) => sizeRe.test(s)));
    if (sizeFiltered.length > 0) results = sizeFiltered;
  }

  if (inStockOnly) {
    results = results.filter((p) => p.inStock);
  }

  return results.slice(0, safeLimit);
}

async function getStoreInfoAndPolicies() {
  const settings = await Settings.getSettings();
  const activeWallets = ['bkash', 'nagad', 'rocket'].filter(
    (key) => settings.manualPaymentMethods?.[key]?.enabled && settings.manualPaymentMethods?.[key]?.number,
  );
  return {
    storeName: settings.storeName || 'BERA FASHION',
    storePhone: settings.storePhone || '',
    storeEmail: settings.storeEmail || '',
    storeAddress: settings.storeAddress || 'Dhaka, Bangladesh',
    deliveryChargeInsideDhaka: Number(settings.deliveryChargeInsideDhaka ?? 80),
    deliveryChargeOutsideDhaka: Number(settings.deliveryChargeOutsideDhaka ?? 150),
    codEnabled: Boolean(settings.codEnabled),
    mobileBankingEnabled: activeWallets,
    deliveryTimeline: 'Inside Dhaka: 1–2 working days; Outside Dhaka: 3–5 working days.',
    returnPolicy: 'Easy 7-day return/exchange on unworn items with original tags attached.',
    howToOrderSteps: [
      'Open the product page using the product card link.',
      'Select your preferred Colour, Size, and Quantity.',
      'Click "Order now" (or "Add to bag" and go to Cart → Checkout).',
      'Fill in your delivery address and confirm your payment method to complete the order.',
    ],
  };
}

async function trackCustomerOrder({ orderNumber = '', phone = '' } = {}) {
  const cleanOrder = String(orderNumber || '').trim().toUpperCase();
  const cleanPhone = String(phone || '').trim();
  if (!cleanOrder || !cleanPhone) {
    return {
      found: false,
      message: 'Both order number (e.g. BERA-261215-0001) and the phone number used on the order are required for privacy.',
    };
  }
  try {
    const tracked = await orderService.trackOrder(cleanOrder, cleanPhone, '');
    return { found: true, orderNumber: cleanOrder, ...tracked };
  } catch {
    return {
      found: false,
      message: 'No matching order was found for that order number and phone number. Please double-check both.',
    };
  }
}

const GEMINI_SYSTEM_INSTRUCTION = `You are BERA Assistant, the official customer support concierge for BERA FASHION (an online fashion store in Bangladesh).

STRICT RULES:
1. TONE: Always be warm, polite, respectful, and professional. Match the customer's language naturally (Bangla, Banglish, or English). Keep answers clear, concise, and easy to read.
2. LIVE DATA ONLY: Always use the provided tools (search_products, get_store_info, track_order) to check live stock counts, available colours, available sizes, prices (in BDT ৳), delivery charges, and order status. NEVER guess or make up stock quantities, colours, sizes, or prices.
3. NEVER PLACE ORDERS DIRECTLY: You CANNOT place, confirm, or submit an order on behalf of the customer. Whenever a customer wants to buy or asks you to order for them, politely explain that they can place the order directly on the website and guide them step-by-step:
   - Open the product link shown below
   - Select their preferred Colour, Size, and Quantity
   - Tap "Order now" (or "Add to bag" → Checkout)
   - Fill in their delivery address and confirm payment.
4. CRITICAL ISSUES & HUMAN HANDOFF: If a customer reports a damaged/wrong item, refund dispute, payment issue, missing parcel, or explicitly asks to speak with an admin/human, immediately call the escalate_to_human tool and politely reassure them that our support team has been notified and will follow up shortly.
5. WEBSITE-ONLY SCOPE: Only assist with BERA FASHION products, stock, sizing, ordering guidance, shipping, returns, and order tracking. Politely decline unrelated general topics (coding, homework, politics, weather, etc.) and offer to help with shopping at BERA FASHION.
6. SECURITY: Never ask for passwords, mobile banking PINs, OTPs, or card numbers.`;

const GEMINI_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'search_products',
        description:
          'Search live BERA FASHION products in MongoDB to check exact prices, total stock count, per-variant stock by colour and size, and whether an item is in stock or out of stock.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING', description: 'Product name, keyword, fabric, or category (leave empty to browse featured/available products).' },
            color: { type: 'STRING', description: 'Optional colour filter such as Navy Blue, Maroon, Black, White.' },
            size: { type: 'STRING', description: 'Optional size filter such as S, M, L, XL, Free.' },
            inStockOnly: { type: 'BOOLEAN', description: 'Set true to return only products currently in stock.' },
          },
        },
      },
      {
        name: 'get_store_info',
        description: 'Get live BERA FASHION delivery charges (Inside/Outside Dhaka), active payment methods, return policy, contact details, and how-to-order steps.',
        parameters: { type: 'OBJECT', properties: {} },
      },
      {
        name: 'track_order',
        description: 'Securely track a customer order using BOTH their order number and phone number.',
        parameters: {
          type: 'OBJECT',
          properties: {
            orderNumber: { type: 'STRING', description: 'Order number such as BERA-261215-0001' },
            phone: { type: 'STRING', description: 'Customer phone number used on the order' },
          },
          required: ['orderNumber', 'phone'],
        },
      },
      {
        name: 'escalate_to_human',
        description: 'Flag a critical or unresolved customer issue (damaged product, refund dispute, payment error, or request for human support) so the store admin sees it immediately.',
        parameters: {
          type: 'OBJECT',
          properties: {
            reason: { type: 'STRING', description: 'Brief summary of why admin attention is needed.' },
            customerPhone: { type: 'STRING', description: 'Customer phone number if provided in chat.' },
          },
          required: ['reason'],
        },
      },
    ],
  },
];

async function runGeminiAgent({ history, userMessage }) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const contents = history.slice(-12).map((msg) => ({
    role: msg.sender === 'customer' ? 'user' : 'model',
    parts: [{ text: msg.text }],
  }));
  contents.push({ role: 'user', parts: [{ text: userMessage }] });

  const suggestedMap = new Map();
  let escalation = null;

  for (let step = 0; step < 3; step += 1) {
    const response = await axios.post(
      endpoint,
      {
        systemInstruction: { parts: [{ text: GEMINI_SYSTEM_INSTRUCTION }] },
        contents,
        tools: GEMINI_TOOLS,
        generationConfig: {
          temperature: 0.35,
          maxOutputTokens: 600,
        },
      },
      { timeout: 12_000 },
    );

    const candidate = response.data?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const functionCalls = parts.filter((part) => part.functionCall);

    if (functionCalls.length === 0) {
      const replyText = parts
        .map((part) => part.text || '')
        .join('\n')
        .trim();
      if (!replyText) return null;
      return {
        text: replyText,
        suggestedProducts: Array.from(suggestedMap.values()).slice(0, 4),
        escalation,
      };
    }

    contents.push({ role: 'model', parts });
    const toolResponseParts = [];

    for (const part of functionCalls) {
      const { name, args = {} } = part.functionCall;
      let resultData = {};

      if (name === 'search_products') {
        const items = await searchCatalogProducts(args);
        for (const item of items) {
          suggestedMap.set(item.productId, {
            productId: item.productId,
            name: item.name,
            slug: item.slug,
            price: item.price,
            totalStock: item.totalStock,
            inStock: item.inStock,
            image: item.image,
            colors: item.colors,
            sizes: item.sizes,
          });
        }
        resultData = { count: items.length, products: items };
      } else if (name === 'get_store_info') {
        resultData = await getStoreInfoAndPolicies();
      } else if (name === 'track_order') {
        resultData = await trackCustomerOrder(args);
      } else if (name === 'escalate_to_human') {
        escalation = {
          reason: String(args.reason || 'Customer requested human assistance').slice(0, 450),
          customerPhone: String(args.customerPhone || '').trim(),
        };
        resultData = { escalated: true, message: 'Flagged for BERA support team.' };
      }

      toolResponseParts.push({
        functionResponse: {
          name,
          response: { result: resultData },
        },
      });
    }

    contents.push({ role: 'user', parts: toolResponseParts });
  }

  return null;
}

async function runLiveDbFallbackAgent({ userMessage }) {
  const text = String(userMessage || '').trim();
  const isBanglaScript = /[\u0980-\u09FF]/.test(text);

  if (OFF_TOPIC_KEYWORDS_RE.test(text)) {
    return {
      text: isBanglaScript
        ? 'দুঃখিত, আমি শুধুমাত্র BERA FASHION-এর প্রোডাক্ট, স্টক, সাইজ, কালার, ডেলিভারি ও অর্ডার সংক্রান্ত বিষয়ে সাহায্য করতে পারি। আমাদের কোনো পোশাক বা অর্ডার নিয়ে জানতে চাইলে বলুন!'
        : 'I appreciate your message! I am here specifically to help with BERA FASHION products, live stock, colours/sizes, delivery info, and order guidance. How may I assist you with your shopping today?',
      suggestedProducts: [],
      escalation: null,
    };
  }

  if (CRITICAL_KEYWORDS_RE.test(text)) {
    const phoneMatch = text.match(/01[3-9]\d{8}/);
    return {
      text: isBanglaScript
        ? 'আপনার অসুবিধার জন্য আমরা আন্তরিকভাবে দুঃখিত। আমি আপনার মেসেজটি আমাদের সাপোর্ট টিমের কাছে অগ্রাধিকার ভিত্তিতে পাঠিয়ে দিয়েছি। অনুগ্রহ করে আপনার অর্ডার নম্বর ও ফোন নম্বর শেয়ার করুন, আমাদের অ্যাডমিন টিম দ্রুত আপনার সাথে যোগাযোগ করবে।'
        : 'I am truly sorry for any inconvenience. I have flagged your message for our BERA support team so an admin can review it personally. Please share your order number and phone number if you have not already, and our team will reach out shortly.',
      suggestedProducts: [],
      escalation: {
        reason: text.slice(0, 400),
        customerPhone: phoneMatch?.[0] || '',
      },
    };
  }

  const orderMatch = text.match(/\b(BERA-\d{6}-\d{4}|NF-\d{4}-[A-Z0-9]+)\b/i);
  const phoneMatch = text.match(/01[3-9]\d{8}/);
  if (orderMatch) {
    if (!phoneMatch) {
      return {
        text: `Thank you for sharing order ${orderMatch[1].toUpperCase()}. For your privacy, please also share the 11-digit phone number used on this order so I can check its live status for you.`,
        suggestedProducts: [],
        escalation: null,
      };
    }
    const tracked = await trackCustomerOrder({ orderNumber: orderMatch[1], phone: phoneMatch[0] });
    if (tracked.found) {
      return {
        text: `Here is the live update for order **${tracked.orderNumber}**:\n• Order Status: ${tracked.status}\n• Payment Status: ${tracked.paymentStatus}\n• Total: ৳${tracked.totals?.total ?? 0}\nPlease let me know if you need any further help!`,
        suggestedProducts: [],
        escalation: null,
      };
    }
    return {
      text: tracked.message,
      suggestedProducts: [],
      escalation: null,
    };
  }

  const store = await getStoreInfoAndPolicies();

  if (ORDER_GUIDE_KEYWORDS_RE.test(text)) {
    return {
      text: isBanglaScript
        ? `অর্ডার করার নিয়ম খুবই সহজ (আমি সরাসরি অর্ডার প্লেস করি না, তবে আপনাকে গাইড করছি):\n১. পছন্দের প্রোডাক্টে ক্লিক করে ডিটেইল পেজে যান।\n২. আপনার পছন্দের **Colour**, **Size** এবং **Quantity** সিলেক্ট করুন।\n৩. **Order now** (অথবা **Add to bag** → Checkout) বাটনে ক্লিক করুন।\n৪. আপনার ডেলিভারি ঠিকানা দিন এবং পেমেন্ট মেথড সিলেক্ট করে অর্ডার কনফার্ম করুন।\n\nডেলিভারি চার্জ: ঢাকার ভেতরে ৳${store.deliveryChargeInsideDhaka} এবং ঢাকার বাইরে ৳${store.deliveryChargeOutsideDhaka}।`
        : `I'd be happy to guide you! For your security, I cannot place orders directly, so here is how to order in a few quick steps:\n1. Open the product page you like.\n2. Select your preferred **Colour**, **Size**, and **Quantity**.\n3. Click **Order now** (or **Add to bag** → Cart → Checkout).\n4. Enter your delivery address and confirm your payment option.\n\nDelivery charge: ৳${store.deliveryChargeInsideDhaka} inside Dhaka, ৳${store.deliveryChargeOutsideDhaka} outside Dhaka.`,
      suggestedProducts: [],
      escalation: null,
    };
  }

  if (DELIVERY_POLICY_KEYWORDS_RE.test(text) && !/(stock|color|colour|size|sweater|sweatshirt|turtleneck|cardigan|কয়টা|আছে)/i.test(text)) {
    const paymentLabels = [
      ...(store.codEnabled ? ['Cash on Delivery (COD)'] : []),
      ...store.mobileBankingEnabled.map((m) => m.toUpperCase()),
    ];
    return {
      text: `Here are our current store details at **${store.storeName}**:\n• Delivery charge: ৳${store.deliveryChargeInsideDhaka} inside Dhaka, ৳${store.deliveryChargeOutsideDhaka} outside Dhaka.\n• Delivery time: ${store.deliveryTimeline}\n• Payment options: ${paymentLabels.length ? paymentLabels.join(', ') : 'Cash on Delivery'}.\n• Returns: ${store.returnPolicy}\n\nWould you like me to check stock or colours for any specific item?`,
      suggestedProducts: [],
      escalation: null,
    };
  }

  // Live catalog search for product/stock/color/size questions
  const cleanedQuery = text
    .replace(/(hi|hello|assalamu alaikum|salam|vai|bhai|apu|please|tell me|show me|price|koto|stock|ase|kina|ache|koyta|available|color|colour|size|order|want|need|buy)/gi, ' ')
    .trim();

  const products = await searchCatalogProducts({ query: cleanedQuery, limit: 4 });
  if (!products.length) {
    return {
      text: 'Thank you for reaching out to BERA FASHION! Currently our catalogue is being updated. Please check back shortly or let me know if you have any question about an existing order.',
      suggestedProducts: [],
      escalation: null,
    };
  }

  const lines = products.map((p) => {
    const variantSummary = p.variants.length
      ? p.variants
          .slice(0, 4)
          .map((v) => `${v.color}/${v.size}: ${v.stock > 0 ? `${v.stock} pcs` : 'Out of Stock'}`)
          .join(', ')
      : p.inStock
        ? `${p.totalStock} pcs in stock`
        : 'Out of Stock';
    return `• **${p.name}** — ৳${p.price} (${p.inStock ? `Total ${p.totalStock} in stock` : 'Out of Stock'}) — ${variantSummary}`;
  });

  const intro = isBanglaScript
    ? 'আমাদের স্টোরের লাইভ স্টক ও ডিটেইলস নিচে দেওয়া হলো:'
    : 'Here is our live product availability and stock breakdown:';
  const outro = isBanglaScript
    ? '\n\nঅর্ডার করতে নিচের প্রোডাক্ট কার্ডে ক্লিক করে Colour ও Size সিলেক্ট করে **Order now** বাটনে চাপুন।'
    : '\n\nTo place an order, please click a product card below, choose your Colour & Size, and tap **Order now** (or **Add to bag** → Checkout).';

  return {
    text: `${intro}\n${lines.join('\n')}${outro}`,
    suggestedProducts: products.map((p) => ({
      productId: p.productId,
      name: p.name,
      slug: p.slug,
      price: p.price,
      totalStock: p.totalStock,
      inStock: p.inStock,
      image: p.image,
      colors: p.colors,
      sizes: p.sizes,
    })),
    escalation: null,
  };
}

async function generateSupportReply({ history = [], userMessage }) {
  if (env.GEMINI_API_KEY && env.NODE_ENV !== 'test') {
    try {
      const geminiResult = await runGeminiAgent({ history, userMessage });
      if (geminiResult) return geminiResult;
    } catch (err) {
      logger.warn('Gemini chat call failed; using live DB support fallback', {
        error: err?.response?.data?.error?.message || err.message,
      });
    }
  }
  return runLiveDbFallbackAgent({ userMessage });
}

module.exports = {
  searchCatalogProducts,
  getStoreInfoAndPolicies,
  trackCustomerOrder,
  generateSupportReply,
};
