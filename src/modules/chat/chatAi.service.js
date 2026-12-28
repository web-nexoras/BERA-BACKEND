'use strict';

const axios = require('axios');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const Product = require('../product/product.model');
const ProductVariant = require('../variant/variant.model');
const Settings = require('../admin/settings.model');
const orderService = require('../order/order.service');

const OWNER_CONTACT_NUMBER = '01577361304';
const ADVANCE_PAYMENT_NUMBER = '01894277518';

const CRITICAL_KEYWORDS_RE =
  /(refund|damaged|broken|defective|wrong item|wrong product|missing item|complaint|dispute|chargeback|fraud|scam|রিফান্ড|নষ্ট|ছেঁড়া|ভুল প্রোডাক্ট|অভিযোগ)/i;

const ADVANCE_PAYMENT_RE =
  /(bkash|b-kash|bks|nagad|nagod|rocket|racket|advance\s*pay|prepay|pre-pay|age\s*pay|age\s*payment|send\s*money|payment\s*number|বিকাশ|নগদ|রকেট|অ্যাডভান্স\s*পেমেন্ট|আগে\s*পেমেন্ট)/i;

const OWNER_CONTACT_RE =
  /(owner|malik|admin|manager|contact\s*number|phone\s*number|mobile\s*number|hotline|helpline|whatsapp|call\s*(korte|korbo|kora|me|you)|speak\s*to\s*(a\s*)?(human|admin|manager|owner)|real\s*person|talk\s*to\s*(support|owner|admin)|মালিক|অ্যাডমিন|ওনার|কন্টাক্ট|ফোন\s*নম্বর|নাম্বার|কথা\s*বলতে\s*চাই|সরাসরি\s*কথা)/i;

const ORDER_GUIDE_KEYWORDS_RE =
  /(how to order|how do i order|order korbo|kivabe order|ki vabe order|place (an )?order|buy now|order korte|অর্ডার করব|কিভাবে অর্ডার|কীভাবে অর্ডার|অর্ডার করতে)/i;

const DELIVERY_POLICY_KEYWORDS_RE =
  /(delivery|shipping|charge|dhaka|courier|return|exchange|payment|cod|cash on delivery|bkash|nagad|rocket|ডেলিভারি|চার্জ|রিটার্ন|পেমেন্ট)/i;

const OFF_TOPIC_KEYWORDS_RE =
  /(write (me )?(code|python|javascript|essay|poem)|solve this math|weather today|who is the president|prime minister|cricket score|football match|recipe for|tell me a joke)/i;

const GREETING_ONLY_RE =
  /^(hi+|hey+|hello+|hlw|hlo|yo|salam|assalamu\s*alaikum|as-salamu\s*alaikum|good\s*(morning|afternoon|evening)|kemon\s*(achen|aso|acho|asen)|kmn\s*(achen|aso|acho|asen)|how\s*are\s*you|kmn\s*aso\s*(tmi|tumi)|kemon\s*aso\s*(tmi|tumi)|হাই|হ্যালো|হেলো|সালাম|আসসালামু\s*আলাইকুম|কেমন\s*(আছেন|আছো|আছ))[\s!?.،,]*$/i;

const THANKS_ONLY_RE =
  /^(thanks?|thank\s*you|thx|ty|ok+|okay|alright|got\s*it|thik\s*ase|accha|acha|dhonnobad|bye|allah\s*hafez|ধন্যবাদ|ঠিক\s*আছে|আচ্ছা|আল্লাহ\s*হাফেজ)[\s!?.،,]*$/i;

const BROWSE_ALL_RE =
  /(ki ki (product|item|jinish|dress|collection)?\s*(ase|ache)|show (me )?(all |your )?(products?|collection|items?)|all products?|what do you (have|sell)|কি কি (প্রোডাক্ট|কালেকশন)?\s*আছে|সব প্রোডাক্ট)/i;

const COLOR_ALIASES = [
  { canonical: 'Black', patterns: ['black', 'kalo', 'কালো'] },
  { canonical: 'White', patterns: ['white', 'off white', 'off-white', 'sada', 'সাদা'] },
  { canonical: 'Navy', patterns: ['navy', 'navy blue'] },
  { canonical: 'Blue', patterns: ['blue', 'nil', 'নীল'] },
  { canonical: 'Maroon', patterns: ['maroon', 'burgundy', 'wine', 'মেরুন'] },
  { canonical: 'Red', patterns: ['red', 'lal', 'লাল'] },
  { canonical: 'Pink', patterns: ['pink', 'blush', 'rose', 'golapi', 'গোলাপি'] },
  { canonical: 'Green', patterns: ['green', 'emerald', 'olive', 'sobuj', 'সবুজ'] },
  { canonical: 'Brown', patterns: ['brown', 'camel', 'beige', 'tan', 'chocolate', 'খয়েরি'] },
  { canonical: 'Grey', patterns: ['grey', 'gray', 'ash', 'charcoal', 'ধূসর'] },
  { canonical: 'Cream', patterns: ['cream', 'ivory', 'ক্রিম'] },
  { canonical: 'Yellow', patterns: ['yellow', 'mustard', 'holud', 'হলুদ'] },
  { canonical: 'Purple', patterns: ['purple', 'lavender', 'beguni', 'বেগুনি'] },
];

const SIZE_RE = /\b(xxs|xs|s|m|l|xl|xxl|2xl|3xl|free\s*size|free)\b/i;

const STOP_WORDS = new Set([
  'hi', 'hello', 'hey', 'hlw', 'hlo', 'salam', 'assalamu', 'alaikum', 'vai', 'bhai', 'apu',
  'please', 'plz', 'pls', 'tell', 'show', 'me', 'give', 'price', 'koto', 'stock', 'ase',
  'ache', 'kina', 'koyta', 'available', 'color', 'colour', 'colors', 'colours', 'size',
  'sizes', 'order', 'want', 'need', 'buy', 'kichu', 'kisu', 'kon', 'konta', 'kono', 'any',
  'do', 'you', 'have', 'is', 'are', 'the', 'in', 'of', 'for', 'a', 'an', 'and', 'or', 'what',
  'which', 'how', 'much', 'many', 'left', 'there', 'this', 'that', 'with', 'er', 'ta', 'te',
  'আছে', 'কিনা', 'কয়টা', 'দাম', 'কত', 'কোনো', 'কিছু', 'কালার', 'সাইজ', 'স্টক', 'হবে',
]);

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectRequestedColor(text) {
  const lower = String(text || '').toLowerCase();
  for (const entry of COLOR_ALIASES) {
    for (const pat of entry.patterns) {
      const re = /[\u0980-\u09FF]/.test(pat)
        ? new RegExp(escapeRegex(pat), 'i')
        : new RegExp(`\\b${escapeRegex(pat)}\\b`, 'i');
      if (re.test(lower)) {
        return entry.canonical;
      }
    }
  }
  return '';
}

function detectLanguageStyle(text) {
  if (/[\u0980-\u09FF]/.test(text)) return 'bn';
  if (
    /\b(ase|ache|koto|koyta|kichu|kisu|kina|kivabe|korbo|korte|vai|bhai|apu|kemon|kmn|dhonnobad|thik|amr|apnr|apnar|kalo|sada|lal|nil|golapi|sobuj|salam|assalamu)\b/i.test(
      text,
    )
  ) {
    return 'banglish';
  }
  return 'en';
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

async function getAvailableStoreColors() {
  const colors = await ProductVariant.distinct('color', { isActive: { $ne: false }, stock: { $gt: 0 } });
  return colors.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 15);
}

async function searchCatalogProducts({
  query = '',
  color = '',
  size = '',
  inStockOnly = false,
  limit = 10,
} = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 10), 20);
  const fetchCap = Math.max(safeLimit * 3, 24);
  const cleanQuery = String(query || '').trim();
  const cleanColor = String(color || '').trim();
  const cleanSize = String(size || '').trim();
  const hasSpecificCriteria = Boolean(cleanQuery || cleanColor || cleanSize);

  const filter = { isDeleted: false, isActive: { $ne: false }, status: 'active' };
  let products = [];

  if (cleanColor && !cleanQuery) {
    const colorRe = new RegExp(escapeRegex(cleanColor), 'i');
    const matchedVariants = await ProductVariant.find({ isActive: { $ne: false }, color: colorRe })
      .select('product')
      .lean();
    const variantProductIds = matchedVariants.map((v) => v.product);
    products = await Product.find({
      ...filter,
      $or: [
        ...(variantProductIds.length ? [{ _id: { $in: variantProductIds } }] : []),
        { name: colorRe },
        { tags: colorRe },
      ],
    })
      .populate('category', 'name slug')
      .populate('brand', 'name slug')
      .limit(fetchCap)
      .lean();
  } else if (cleanQuery) {
    const terms = cleanQuery
      .split(/\s+/)
      .map((t) => t.replace(/[^\p{L}\p{N}-]/gu, '').toLowerCase())
      .filter((t) => t.length >= 2 && !STOP_WORDS.has(t))
      .slice(0, 5);

    if (terms.length > 0) {
      const regexes = terms.map((t) => new RegExp(escapeRegex(t), 'i'));
      const matchedVariants = await ProductVariant.find({
        isActive: { $ne: false },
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
        .limit(fetchCap)
        .lean();
    }
  } else if (!hasSpecificCriteria) {
    // Only return general browse items when no specific query/color/size was requested
    products = await Product.find(filter)
      .populate('category', 'name slug')
      .populate('brand', 'name slug')
      .sort({ isFeatured: -1, createdAt: -1 })
      .limit(fetchCap)
      .lean();
  }

  if (!products.length) return [];

  const productIds = products.map((p) => p._id);
  const allVariants = await ProductVariant.find({
    product: { $in: productIds },
    isActive: { $ne: false },
  })
    .select('product sku color size price stock isActive')
    .lean();

  const byProduct = new Map();
  for (const v of allVariants) {
    const pid = String(v.product);
    if (!byProduct.has(pid)) byProduct.set(pid, []);
    byProduct.get(pid).push(v);
  }

  let results = products.map((p) => serializeProductForAi(p, byProduct.get(String(p._id)) || []));

  // Strict color filter — never return unrelated colours if the requested colour is absent
  if (cleanColor) {
    const colorRe = new RegExp(escapeRegex(cleanColor), 'i');
    results = results.filter(
      (p) => p.colors.some((c) => colorRe.test(c)) || colorRe.test(p.name),
    );
  }

  // Strict size filter
  if (cleanSize) {
    const sizeRe = new RegExp(`^${escapeRegex(cleanSize)}$`, 'i');
    results = results.filter((p) => p.sizes.some((s) => sizeRe.test(s)));
  }

  if (inStockOnly) {
    results = results.filter((p) => p.inStock);
  }

  // Always prioritize in-stock items before out-of-stock items so AI never reports out-of-stock first
  results.sort((a, b) => Number(b.inStock) - Number(a.inStock) || b.totalStock - a.totalStock);

  return results.slice(0, safeLimit);
}

async function getStoreInfoAndPolicies() {
  const settings = await Settings.getSettings();
  const activeWallets = ['bkash', 'nagad', 'rocket'].filter(
    (key) => settings.manualPaymentMethods?.[key]?.enabled && settings.manualPaymentMethods?.[key]?.number,
  );
  return {
    storeName: settings.storeName || 'BERA FASHION',
    storePhone: settings.storePhone || OWNER_CONTACT_NUMBER,
    ownerContactPhone: settings.storePhone || OWNER_CONTACT_NUMBER,
    advancePaymentNumber: ADVANCE_PAYMENT_NUMBER,
    advancePaymentMethods: ['bKash', 'Nagad', 'Rocket'],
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
      message:
        'Both order number (e.g. BERA-261215-0001) and the phone number used on the order are required for privacy.',
    };
  }
  try {
    const tracked = await orderService.trackOrder(cleanOrder, cleanPhone, '');
    return { found: true, orderNumber: cleanOrder, ...tracked };
  } catch {
    return {
      found: false,
      message:
        'No matching order was found for that order number and phone number. Please double-check both.',
    };
  }
}

const GEMINI_SYSTEM_INSTRUCTION = `You are a highly trained, warm, and professional human customer support representative for BERA FASHION (a modern fashion e-commerce store in Bangladesh).

HOW YOU MUST BEHAVE (FOLLOW STRICTLY):
1. SOUND 100% HUMAN & POLITE:
   - Be genuinely warm, calm, respectful, and concise (1–4 short sentences unless the customer asks for a detailed breakdown).
   - Match the customer's exact language and tone naturally: Bangla script → Bangla; Banglish (e.g. "kmn aso?", "black kichu ase?", "valo konta hbe?") → polite Banglish/Bangla; English → English.
   - Write CLEAN plain text like WhatsApp/Messenger — NEVER use raw markdown asterisks (** or *) or robotic templates.
2. HANDLE EVERY CUSTOMER SITUATION SMARTLY:
   - Greetings / small talk ("hi", "assalamu alaikum", "kmn aso tmi?"): Reply warmly like a real person and ask how you can help. NEVER call search_products or dump product lists on a greeting or "thanks/ok".
   - Recommendations ("valo konta hbe?", "winter er jonno konta best?"): Ask 1 short clarifying question OR recommend based on live catalog items using search_products.
   - Sizing, fabric, styling, wash care, delivery time, return policy, payment (COD): Answer clearly and accurately. Use get_store_info for exact delivery charges and policies.
   - Stock / Colour / Size checks: Always call search_products with the exact colour, size, or product keyword asked. Report exact live stock counts, colours, sizes, and BDT (৳) prices. If multiple entries share the same product name (e.g., different colours), ALWAYS highlight the IN-STOCK colours/variants accurately and NEVER say a product is out of stock if any colour/variant of it is in stock! If 0 items match, honestly say it is not currently in stock and mention available colours/options — NEVER show unrelated items as if they matched.
3. ADVANCE PAYMENT (bKash / Nagad / Rocket) & OWNER CONTACT:
   - Whenever a customer wants to pay in advance or asks for bKash, Nagad, or Rocket number (e.g. "age payment korte chai", "bkash number", "nagad", "rocket"), ALWAYS politely provide our official bKash, Nagad & Rocket number: ${ADVANCE_PAYMENT_NUMBER} (account is active on all three: bKash, Nagad, and Rocket). Ask them to share their Transaction ID (TrxID) and order number after sending, and remind them never to share their PIN or OTP.
   - Whenever a customer asks to speak with the Owner, Admin, Manager, or asks for a phone/contact/WhatsApp number (e.g. "owner er sathe kotha bolte chai", "contact number den", "call korte chai"), ALWAYS politely share our Owner's direct contact number: ${OWNER_CONTACT_NUMBER}.
   - If they also have a complaint, refund request, damaged/wrong item, or urgent order problem, ALSO call escalate_to_human so the admin sees it in the dashboard immediately.
4. NEVER PLACE ORDERS DIRECTLY:
   - You cannot submit or place orders yourself. When a customer wants to buy, politely guide them step-by-step: tap the product card → select Colour, Size & Quantity → tap "Order now" → fill in Name, Phone, Division & Full Address → confirm Cash on Delivery.
5. SECURITY & PRIVACY:
   - Never ask for passwords, PINs, OTPs, or card details. For order tracking, require BOTH order number and the phone number used on the order via track_order.`;

const GEMINI_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'search_products',
        description:
          'Search live BERA FASHION products in MongoDB. Pass ONLY the specific product keyword, colour, or size the customer asked about. Leave all parameters empty ONLY when the customer explicitly asks to browse all products.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: {
              type: 'STRING',
              description: 'Specific product name or category keyword (e.g. "sweater", "palazzo", "t-shirt").',
            },
            color: {
              type: 'STRING',
              description: 'Exact colour requested by the customer (e.g. "Black", "Navy Blue", "Maroon", "Pink").',
            },
            size: {
              type: 'STRING',
              description: 'Optional size filter such as S, M, L, XL, Free.',
            },
            inStockOnly: {
              type: 'BOOLEAN',
              description: 'Set true to return only products currently in stock.',
            },
          },
        },
      },
      {
        name: 'get_store_info',
        description:
          'Get live BERA FASHION delivery charges (Inside/Outside Dhaka), payment methods, return policy, and how-to-order steps.',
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
        description:
          'Flag a critical or unresolved customer issue (damaged product, refund dispute, complaint, or request for human support) so the store admin sees it immediately.',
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

  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const rawTurns = history
    .slice(-12)
    .filter((msg) => msg && msg.text)
    .map((msg) => ({
      role: msg.sender === 'customer' ? 'user' : 'model',
      text: String(msg.text),
    }));
  rawTurns.push({ role: 'user', text: String(userMessage) });

  // Merge consecutive same-role turns and ensure conversation starts with 'user'
  const contents = [];
  for (const turn of rawTurns) {
    if (contents.length === 0 && turn.role !== 'user') continue;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      prev.parts[0].text = `${prev.parts[0].text}\n${turn.text}`;
    } else {
      contents.push({ role: turn.role, parts: [{ text: turn.text }] });
    }
  }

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
          temperature: 0.4,
          maxOutputTokens: 450,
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
        const availableColors = items.length === 0 && args.color ? await getAvailableStoreColors() : [];
        resultData = {
          count: items.length,
          products: items,
          ...(availableColors.length ? { availableColorsInStore: availableColors } : {}),
        };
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
  const lang = detectLanguageStyle(text);
  const isBangla = lang === 'bn';
  const isBanglish = lang === 'banglish';

  // 1. Pure greetings — respond naturally like a human, never dump products!
  if (GREETING_ONLY_RE.test(text)) {
    const isSalam = /(salam|assalamu|সালাম|আসসালামু)/i.test(text);
    let reply;
    if (isSalam) {
      reply = isBangla
        ? 'ওয়ালাইকুম আসসালাম! কেমন আছেন? BERA FASHION-এ স্বাগতম। আমি কীভাবে আপনার সহযোগিতা করতে পারি?'
        : 'Wa Alaikum Assalam! Kemon achen? BERA FASHION-e swagotom. Ami kivabe apnar sohojogita korte pari?';
    } else if (isBangla) {
      reply = 'হাই! BERA FASHION-এ স্বাগতম। আমি কীভাবে আপনার সহযোগিতা করতে পারি?';
    } else if (isBanglish) {
      reply = 'Hi! BERA FASHION-e swagotom. Ami kivabe apnar sohojogita korte pari?';
    } else {
      reply = 'Hi! Welcome to BERA FASHION. How can I help you today?';
    }
    return { text: reply, suggestedProducts: [], escalation: null };
  }

  // 2. Thanks / OK / Bye — polite short human response, no product dump
  if (THANKS_ONLY_RE.test(text)) {
    const reply = isBangla
      ? 'ধন্যবাদ! আর কোনো কিছু জানার থাকলে নির্দ্বিধায় মেসেজ করুন।'
      : isBanglish
        ? 'Welcome! Ar kono kichu janar thakle nirdidhay message korben.'
        : "You're very welcome! Feel free to message anytime if you need anything else.";
    return { text: reply, suggestedProducts: [], escalation: null };
  }

  // 3. Off-topic
  if (OFF_TOPIC_KEYWORDS_RE.test(text)) {
    return {
      text: isBangla
        ? 'দুঃখিত, আমি শুধুমাত্র BERA FASHION-এর প্রোডাক্ট, স্টক, সাইজ, কালার, ডেলিভারি ও অর্ডার সংক্রান্ত বিষয়ে সাহায্য করতে পারি।'
        : 'I can only help with BERA FASHION products, stock, colours, sizes, delivery, and orders. Let me know what you are looking for!',
      suggestedProducts: [],
      escalation: null,
    };
  }

  // 4. Critical complaints / human handoff
  if (CRITICAL_KEYWORDS_RE.test(text)) {
    const phoneMatch = text.match(/01[3-9]\d{8}/);
    return {
      text: isBangla
        ? `আপনার অসুবিধার জন্য আমরা আন্তরিকভাবে দুঃখিত। আমি আপনার মেসেজটি আমাদের সাপোর্ট টিমের কাছে পাঠিয়ে দিয়েছি। সরাসরি কথা বলতে চাইলে আমাদের ওনারের নম্বর ${OWNER_CONTACT_NUMBER}-এ যোগাযোগ করতে পারেন, আর অনুগ্রহ করে আপনার অর্ডার নম্বর ও ফোন নম্বর শেয়ার করুন।`
        : isBanglish
          ? `Apnar osubidhar jonno amra antorikvabe dukkhito. Ami apnar message-ti amader support team-er kache pathiye diyechi. Sorasori kotha bolte chaile amader owner-er number ${OWNER_CONTACT_NUMBER}-e call korte paren.`
          : `I am truly sorry for the inconvenience. I have flagged your message for our support team, and you can also reach our owner directly at ${OWNER_CONTACT_NUMBER}. Please share your order number and phone number if you have not already.`,
      suggestedProducts: [],
      escalation: {
        reason: text.slice(0, 400),
        customerPhone: phoneMatch?.[0] || '',
      },
    };
  }

  // 4b. Direct request to speak with Owner / Admin / Contact Number
  if (OWNER_CONTACT_RE.test(text)) {
    const phoneMatch = text.match(/01[3-9]\d{8}/);
    return {
      text: isBangla
        ? `অবশ্যই! আপনি সরাসরি আমাদের ওনারের সাথে কথা বলতে চাইলে এই নম্বরে যোগাযোগ করতে পারেন: ${OWNER_CONTACT_NUMBER}। এছাড়া এখানেও আপনার প্রশ্ন লিখে রাখলে আমাদের টিম দ্রুত রিপ্লাই দেবে।`
        : isBanglish
          ? `Obossoi! Apni sorasori amader owner-er sathe kotha bolte chaile ei number-e jogajog korte paren: ${OWNER_CONTACT_NUMBER}. Echara ekhaneo message likhe rakhle amader team druto reply dibe.`
          : `Of course! You can contact our owner directly at ${OWNER_CONTACT_NUMBER}. You can also leave your message right here and our team will respond shortly.`,
      suggestedProducts: [],
      escalation: {
        reason: text.slice(0, 400),
        customerPhone: phoneMatch?.[0] || '',
      },
    };
  }

  // 4c. Advance payment inquiry (bKash / Nagad / Rocket)
  if (ADVANCE_PAYMENT_RE.test(text)) {
    return {
      text: isBangla
        ? `আপনি আগে পেমেন্ট করতে চাইলে আমাদের অফিসিয়াল বিকাশ (bKash), নগদ (Nagad) ও রকেট (Rocket) নম্বরে পাঠাতে পারেন: ${ADVANCE_PAYMENT_NUMBER} (এই নম্বরেই ৩টি অ্যাকাউন্ট খোলা আছে)। পেমেন্ট করার পর আপনার Order Number ও Transaction ID (TrxID) আমাদের জানিয়ে দেবেন। নিরাপত্তার জন্য কখনো কারো সাথে আপনার PIN বা OTP শেয়ার করবেন না।`
        : isBanglish
          ? `Apni age payment korte chaile amader official bKash, Nagad & Rocket number-e send korte paren: ${ADVANCE_PAYMENT_NUMBER} (ei number-ei bKash, Nagad & Rocket account kora ase). Payment korar por apnar Order Number ar Transaction ID (TrxID) amader janiye diben. Nirapottar jonno kokhono karo sathe PIN ba OTP share korben na.`
          : `If you'd like to pay in advance, you can send via bKash, Nagad, or Rocket to our official number: ${ADVANCE_PAYMENT_NUMBER} (active on all three). After sending, please share your Order Number and Transaction ID (TrxID) with us. For your safety, never share your PIN or OTP with anyone.`,
      suggestedProducts: [],
      escalation: null,
    };
  }

  // 5. Order tracking
  const orderMatch = text.match(/\b(BERA-\d{6}-\d{4}|NF-\d{4}-[A-Z0-9]+)\b/i);
  const phoneMatch = text.match(/01[3-9]\d{8}/);
  if (orderMatch) {
    if (!phoneMatch) {
      return {
        text: `Thank you for sharing order ${orderMatch[1].toUpperCase()}. Please also share the 11-digit phone number used on this order so I can check its live status for you.`,
        suggestedProducts: [],
        escalation: null,
      };
    }
    const tracked = await trackCustomerOrder({ orderNumber: orderMatch[1], phone: phoneMatch[0] });
    if (tracked.found) {
      return {
        text: `Order **${tracked.orderNumber}** status:\n• Order: ${tracked.status}\n• Payment: ${tracked.paymentStatus}\n• Total: ৳${tracked.totals?.total ?? 0}`,
        suggestedProducts: [],
        escalation: null,
      };
    }
    return { text: tracked.message, suggestedProducts: [], escalation: null };
  }

  const store = await getStoreInfoAndPolicies();

  // 6. Ordering guide (strictly never places an order)
  if (ORDER_GUIDE_KEYWORDS_RE.test(text)) {
    return {
      text: isBangla
        ? `অর্ডার করার নিয়ম খুবই সহজ:\n১. পছন্দের প্রোডাক্টে ক্লিক করে ডিটেইল পেজে যান।\n২. Colour, Size এবং Quantity সিলেক্ট করুন।\n৩. **Order now** বাটনে ক্লিক করে ঠিকানা দিয়ে অর্ডার কনফার্ম করুন।\n\nডেলিভারি চার্জ: ঢাকার ভেতরে ৳${store.deliveryChargeInsideDhaka}, বাইরে ৳${store.deliveryChargeOutsideDhaka}।`
        : `Here is how you can place an order directly on the website:\n1. Open the product page you like.\n2. Select your preferred Colour, Size, and Quantity.\n3. Tap **Order now** (or **Add to bag** → Checkout), enter your address, and confirm.\n\nDelivery charge: ৳${store.deliveryChargeInsideDhaka} inside Dhaka, ৳${store.deliveryChargeOutsideDhaka} outside Dhaka.`,
      suggestedProducts: [],
      escalation: null,
    };
  }

  // 7. Delivery / Return / Payment policy
  if (
    DELIVERY_POLICY_KEYWORDS_RE.test(text) &&
    !/(stock|color|colour|size|sweater|sweatshirt|turtleneck|cardigan|palazzo|shirt|কয়টা)/i.test(text)
  ) {
    return {
      text: isBangla
        ? `ডেলিভারি ও রিটার্ন তথ্য:\n• ঢাকার ভেতরে ডেলিভারি চার্জ ৳${store.deliveryChargeInsideDhaka} (১–২ কর্মদিবস)\n• ঢাকার বাইরে ৳${store.deliveryChargeOutsideDhaka} (৩–৫ কর্মদিবস)\n• পেমেন্ট: Cash on Delivery (COD)\n• রিটার্ন: ৭ দিনের সহজ রিটার্ন/এক্সচেঞ্জ সুবিধা।`
        : `Delivery & policy details:\n• Inside Dhaka: ৳${store.deliveryChargeInsideDhaka} (1–2 working days)\n• Outside Dhaka: ৳${store.deliveryChargeOutsideDhaka} (3–5 working days)\n• Payment: Cash on Delivery (COD)\n• Returns: ${store.returnPolicy}`,
      suggestedProducts: [],
      escalation: null,
    };
  }

  // 8. Specific colour / size / product search (STRICT — never dumps unrelated items!)
  const requestedColor = detectRequestedColor(text);
  const sizeMatch = text.match(SIZE_RE);
  const requestedSize = sizeMatch ? sizeMatch[1].replace(/\s*size/i, '').trim() : '';

  const cleanedTerms = text
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}-]/gu, '').toLowerCase())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  // Remove color words from query when color is already extracted separately
  const colorWordSet = new Set(COLOR_ALIASES.flatMap((c) => c.patterns.map((p) => p.toLowerCase())));
  const productOnlyQuery = cleanedTerms.filter((t) => !colorWordSet.has(t)).join(' ');

  const isBrowseAll = BROWSE_ALL_RE.test(text);

  if (!isBrowseAll && !requestedColor && !requestedSize && !productOnlyQuery) {
    return {
      text: isBangla
        ? 'জি, বলুন! আপনি কোন প্রোডাক্ট, কালার, সাইজ বা ডেলিভারি সম্পর্কে জানতে চাচ্ছেন? নাম বা কালার বললেই আমি এখনই স্টক চেক করে জানাচ্ছি।'
        : isBanglish
          ? 'Ji bolun! Apni kon product, color, size ba delivery somporke jante chachhen? Nam ba color bollei ami ekhoni live stock check kore dicchi.'
          : 'Sure! Which product, colour, size, or delivery detail would you like me to check for you?',
      suggestedProducts: [],
      escalation: null,
    };
  }

  const products = await searchCatalogProducts({
    query: isBrowseAll ? '' : productOnlyQuery,
    color: requestedColor,
    size: requestedSize,
    limit: 4,
  });

  if (!products.length) {
    if (requestedColor) {
      const availableColors = await getAvailableStoreColors();
      const colorListText = availableColors.length ? availableColors.join(', ') : '';
      return {
        text: isBangla
          ? `দুঃখিত, এই মুহূর্তে ${requestedColor} কালারের কোনো প্রোডাক্ট স্টকে নেই।${colorListText ? ` বর্তমানে আমাদের কাছে ${colorListText} কালারগুলো অ্যাভেইলেবল আছে।` : ''}`
          : isBanglish
            ? `Sorry, ei muhurte ${requestedColor} color-er kono product stock-e nei.${colorListText ? ` Bortomane amader kache ${colorListText} color-gulo available ase.` : ''}`
            : `Sorry, we currently don't have any ${requestedColor} items in stock.${colorListText ? ` Available colours right now: ${colorListText}.` : ''}`,
        suggestedProducts: [],
        escalation: null,
      };
    }

    return {
      text: isBangla
        ? `দুঃখিত, "${text.slice(0, 60)}" এর সাথে মিলে এমন কোনো প্রোডাক্ট এখন খুঁজে পাওয়া যায়নি। অন্য কোনো প্রোডাক্ট বা কালার চেক করে দেখব?`
        : isBanglish
          ? `Sorry, "${text.slice(0, 60)}" diye kono product khuje pawa jayni. Onno kono product ba color check kore dekhibo?`
          : `Sorry, I couldn't find any matching item for "${text.slice(0, 60)}". Would you like me to check another item or colour?`,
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
    return `• ${p.name} — ৳${p.price} (${p.inStock ? `${p.totalStock} in stock` : 'Out of Stock'})\n  ${variantSummary}`;
  });

  const intro = requestedColor
    ? isBangla
      ? `${requestedColor} কালারে আমাদের কাছে নিচের প্রোডাক্টগুলো আছে:`
      : `Here is what we currently have in ${requestedColor}:`
    : isBangla
      ? 'আমাদের লাইভ স্টক নিচে দেওয়া হলো:'
      : 'Here is the live stock matching your request:';

  return {
    text: `${intro}\n${lines.join('\n')}`,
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
