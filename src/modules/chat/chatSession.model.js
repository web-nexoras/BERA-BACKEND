'use strict';

const mongoose = require('mongoose');

const CHAT_SESSION_STATUSES = ['ai_active', 'needs_human', 'human_active', 'resolved'];

const chatSessionSchema = new mongoose.Schema(
  {
    visitorId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    customerName: {
      type: String,
      trim: true,
      maxlength: 120,
      default: '',
    },
    customerPhone: {
      type: String,
      trim: true,
      maxlength: 30,
      default: '',
    },
    customerEmail: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 160,
      default: '',
    },
    status: {
      type: String,
      enum: CHAT_SESSION_STATUSES,
      default: 'ai_active',
      index: true,
    },
    escalationReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    lastMessagePreview: {
      type: String,
      trim: true,
      maxlength: 240,
      default: '',
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
    },
    unreadByAdmin: {
      type: Number,
      default: 0,
      min: 0,
    },
    handledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

chatSessionSchema.index({ status: 1, lastMessageAt: -1 });
// Automatically remove inactive chat sessions 15 days after their last message
chatSessionSchema.index({ lastMessageAt: 1 }, { expireAfterSeconds: 15 * 24 * 60 * 60 });

const ChatSession = mongoose.model('ChatSession', chatSessionSchema);

module.exports = ChatSession;
module.exports.CHAT_SESSION_STATUSES = CHAT_SESSION_STATUSES;
