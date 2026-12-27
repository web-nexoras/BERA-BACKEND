'use strict';

const { StatusCodes } = require('http-status-codes');
const ChatSession = require('./chatSession.model');
const ChatMessage = require('./chatMessage.model');
const { generateSupportReply } = require('./chatAi.service');
const AppError = require('../../utils/AppError');
const { calculatePagination, getSkip } = require('../../utils/helpers');

const WELCOME_MESSAGE =
  'Assalamu Alaikum & welcome to BERA FASHION! How can I help you today? Ask me about live stock, available colours & sizes, delivery charges, or how to place an order.';

async function getOrCreateCustomerSession({ visitorId, user = null }) {
  const cleanVisitor = String(visitorId || '').trim().slice(0, 120);
  if (!cleanVisitor && !user?._id) {
    throw new AppError('Visitor identifier is required.', StatusCodes.BAD_REQUEST);
  }

  let session = null;
  if (user?._id) {
    session = await ChatSession.findOne({
      $or: [{ user: user._id }, ...(cleanVisitor ? [{ visitorId: cleanVisitor }] : [])],
      status: { $ne: 'resolved' },
    }).sort({ lastMessageAt: -1 });
  } else {
    session = await ChatSession.findOne({
      visitorId: cleanVisitor,
      status: { $ne: 'resolved' },
    }).sort({ lastMessageAt: -1 });
  }

  if (!session) {
    session = await ChatSession.create({
      visitorId: cleanVisitor || `user:${user._id}`,
      user: user?._id || null,
      customerName: user?.name || '',
      customerEmail: user?.email || '',
      customerPhone: user?.phone || '',
      status: 'ai_active',
      lastMessagePreview: WELCOME_MESSAGE.slice(0, 200),
      lastMessageAt: new Date(),
    });
    await ChatMessage.create({
      session: session._id,
      sender: 'ai',
      senderName: 'BERA Support',
      text: WELCOME_MESSAGE,
    });
  } else if (user?._id && !session.user) {
    session.user = user._id;
    if (!session.customerName && user.name) session.customerName = user.name;
    if (!session.customerEmail && user.email) session.customerEmail = user.email;
    if (!session.customerPhone && user.phone) session.customerPhone = user.phone;
    await session.save();
  }

  const messages = await ChatMessage.find({ session: session._id })
    .sort({ createdAt: 1 })
    .limit(200)
    .lean();

  return { session: session.toObject(), messages };
}

async function sendCustomerMessage({ visitorId, user = null, message, customerName = '', customerPhone = '' }) {
  const cleanText = String(message || '').trim();
  if (!cleanText) {
    throw new AppError('Please enter a message.', StatusCodes.BAD_REQUEST);
  }

  const { session, messages: history } = await getOrCreateCustomerSession({ visitorId, user });
  const sessionDoc = await ChatSession.findById(session._id);

  if (customerName && !sessionDoc.customerName) sessionDoc.customerName = String(customerName).trim().slice(0, 120);
  if (customerPhone && !sessionDoc.customerPhone) sessionDoc.customerPhone = String(customerPhone).trim().slice(0, 30);

  const phoneInMessage = cleanText.match(/01[3-9]\d{8}/);
  if (phoneInMessage && !sessionDoc.customerPhone) {
    sessionDoc.customerPhone = phoneInMessage[0];
  }

  const customerMsg = await ChatMessage.create({
    session: sessionDoc._id,
    sender: 'customer',
    senderName: sessionDoc.customerName || 'Guest',
    text: cleanText,
  });

  sessionDoc.lastMessagePreview = cleanText.slice(0, 200);
  sessionDoc.lastMessageAt = new Date();
  sessionDoc.unreadByAdmin = Number(sessionDoc.unreadByAdmin || 0) + 1;

  let aiMsg = null;
  if (sessionDoc.status !== 'human_active') {
    const aiResult = await generateSupportReply({
      history,
      userMessage: cleanText,
    });

    if (aiResult.escalation) {
      sessionDoc.status = 'needs_human';
      sessionDoc.escalationReason = aiResult.escalation.reason || cleanText.slice(0, 300);
      if (aiResult.escalation.customerPhone && !sessionDoc.customerPhone) {
        sessionDoc.customerPhone = aiResult.escalation.customerPhone;
      }
    }

    aiMsg = await ChatMessage.create({
      session: sessionDoc._id,
      sender: 'ai',
      senderName: 'BERA Support',
      text: aiResult.text,
      suggestedProducts: aiResult.suggestedProducts || [],
      escalated: Boolean(aiResult.escalation),
    });

    sessionDoc.lastMessagePreview = aiResult.text.slice(0, 200);
    sessionDoc.lastMessageAt = new Date();
  }

  await sessionDoc.save();

  return {
    session: sessionDoc.toObject(),
    customerMessage: customerMsg.toObject(),
    replyMessage: aiMsg ? aiMsg.toObject() : null,
  };
}

async function listAdminChatSessions(query = {}) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(Math.max(1, Number(query.limit) || 10), 50);
  const skip = getSkip(page, limit);

  const filter = {};
  if (query.status && query.status !== 'all') {
    filter.status = query.status;
  }
  if (query.search) {
    const re = new RegExp(String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { customerName: re },
      { customerPhone: re },
      { customerEmail: re },
      { lastMessagePreview: re },
      { escalationReason: re },
    ];
  }

  const [sessions, total, needsHumanCount] = await Promise.all([
    ChatSession.find(filter)
      .populate('user', 'name email phone')
      .sort({ status: -1, lastMessageAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ChatSession.countDocuments(filter),
    ChatSession.countDocuments({ status: 'needs_human' }),
  ]);

  return {
    sessions,
    needsHumanCount,
    pagination: calculatePagination(page, limit, total),
  };
}

async function getAdminChatSessionById(sessionId) {
  const session = await ChatSession.findByIdAndUpdate(
    sessionId,
    { $set: { unreadByAdmin: 0 } },
    { returnDocument: 'after' },
  )
    .populate('user', 'name email phone')
    .lean();
  if (!session) throw new AppError('Chat session not found.', StatusCodes.NOT_FOUND);

  const messages = await ChatMessage.find({ session: session._id })
    .sort({ createdAt: 1 })
    .limit(250)
    .lean();

  return { session, messages };
}

async function sendAdminReply(sessionId, adminUser, message) {
  const cleanText = String(message || '').trim();
  if (!cleanText) throw new AppError('Reply message cannot be empty.', StatusCodes.BAD_REQUEST);

  const session = await ChatSession.findById(sessionId);
  if (!session) throw new AppError('Chat session not found.', StatusCodes.NOT_FOUND);

  const adminMsg = await ChatMessage.create({
    session: session._id,
    sender: 'admin',
    senderName: adminUser?.name || 'BERA Support',
    text: cleanText,
  });

  // Taking over pauses AI auto-replies on this thread until handed back.
  session.status = 'human_active';
  session.handledBy = adminUser?._id || adminUser?.id || null;
  session.unreadByAdmin = 0;
  session.lastMessagePreview = cleanText.slice(0, 200);
  session.lastMessageAt = new Date();
  await session.save();

  return { session: session.toObject(), message: adminMsg.toObject() };
}

async function updateAdminChatStatus(sessionId, status, adminId) {
  const session = await ChatSession.findByIdAndUpdate(
    sessionId,
    {
      $set: {
        status,
        unreadByAdmin: 0,
        ...(status === 'human_active' ? { handledBy: adminId } : {}),
        ...(status === 'ai_active' ? { escalationReason: '' } : {}),
      },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (!session) throw new AppError('Chat session not found.', StatusCodes.NOT_FOUND);
  return session;
}

module.exports = {
  getOrCreateCustomerSession,
  sendCustomerMessage,
  listAdminChatSessions,
  getAdminChatSessionById,
  sendAdminReply,
  updateAdminChatStatus,
};
