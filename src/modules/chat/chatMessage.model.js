'use strict';

const mongoose = require('mongoose');

const CHAT_SENDERS = ['customer', 'ai', 'admin'];

const suggestedProductSchema = new mongoose.Schema(
  {
    productId: { type: String, default: '' },
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, trim: true },
    price: { type: Number, default: 0 },
    totalStock: { type: Number, default: 0 },
    inStock: { type: Boolean, default: false },
    image: { type: String, default: '' },
    colors: { type: [String], default: [] },
    sizes: { type: [String], default: [] },
  },
  { _id: false },
);

const chatMessageSchema = new mongoose.Schema(
  {
    session: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ChatSession',
      required: true,
      index: true,
    },
    sender: {
      type: String,
      enum: CHAT_SENDERS,
      required: true,
    },
    senderName: {
      type: String,
      trim: true,
      maxlength: 120,
      default: '',
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 4000,
    },
    suggestedProducts: {
      type: [suggestedProductSchema],
      default: [],
    },
    escalated: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  },
);

chatMessageSchema.index({ session: 1, createdAt: 1 });
// Automatically remove chat messages after 15 days to keep database storage lean
chatMessageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 15 * 24 * 60 * 60 });

const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema);

module.exports = ChatMessage;
module.exports.CHAT_SENDERS = CHAT_SENDERS;
