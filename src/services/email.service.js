'use strict';

/**
 * Email Delivery Service
 * ----------------------
 * Supports two email providers (selected once at startup in `src/config/env.js`):
 *   1. Brevo HTTP API — used when `BREVO_API_KEY` is configured (or `EMAIL_PROVIDER=brevo`).
 *   2. SMTP           — used otherwise (Gmail App Password or any standard SMTP server).
 *
 * All email templates call `sendEmail()`, keeping provider logic in one place.
 */

const nodemailer = require('nodemailer');
const axios = require('axios');
const env = require('../config/env');
const logger = require('../utils/logger');

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const BREVO_ACCOUNT_URL = 'https://api.brevo.com/v3/account';
const REQUEST_TIMEOUT_MS = 10_000;

const provider = env.EMAIL_PROVIDER_SELECTED;

// Gmail App Passwords are often pasted with spaces; strip whitespace so SMTP auth succeeds.
const smtpTransport = provider === 'smtp'
  ? nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS.replace(/\s+/g, ''),
      },
      connectionTimeout: REQUEST_TIMEOUT_MS,
      greetingTimeout: REQUEST_TIMEOUT_MS,
      socketTimeout: REQUEST_TIMEOUT_MS,
    })
  : null;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function getSender() {
  const email = env.EMAIL_FROM || (provider === 'smtp' ? env.SMTP_USER : '');
  if (!email) {
    throw new Error('EMAIL_FROM is not configured. Set it to a verified sender address.');
  }
  return { name: 'BERA FASHION', email };
}

function normalizeRecipient(to) {
  const email = typeof to === 'string' ? to.trim() : to?.email?.trim();
  if (!email) {
    throw new Error('An email recipient address is required.');
  }
  const name = typeof to === 'string' ? undefined : to?.name;
  return { email, name };
}

async function sendViaBrevo({ from, recipient, subject, html, text }) {
  const payload = {
    sender: { name: from.name, email: from.email },
    to: [recipient.name ? { email: recipient.email, name: recipient.name } : { email: recipient.email }],
    subject,
    htmlContent: html,
    textContent: text,
  };

  try {
    await axios.post(BREVO_API_URL, payload, {
      headers: {
        'api-key': env.BREVO_API_KEY,
        'Content-Type': 'application/json',
      },
      timeout: REQUEST_TIMEOUT_MS,
    });
  } catch (error) {
    const details = error.response?.data?.message || error.response?.data || error.message;
    if (/sender/i.test(String(details))) {
      throw new Error(
        `Brevo rejected the sender (${details}). Set EMAIL_FROM to a verified Brevo sender and restart the server.`,
      );
    }
    throw new Error(`Brevo email delivery failed: ${details}`);
  }
}

async function sendViaSmtp({ from, recipient, subject, html, text }) {
  await smtpTransport.sendMail({
    from: { name: from.name, address: from.email },
    to: recipient.name ? { name: recipient.name, address: recipient.email } : recipient.email,
    subject,
    html,
    text,
  });
}

/**
 * Sends a single email using the active provider (`brevo` or `smtp`).
 */
async function sendEmail({ to, subject, html, text }) {
  const from = getSender();
  const recipient = normalizeRecipient(to);
  const plainText = text || subject;

  try {
    if (provider === 'brevo') {
      await sendViaBrevo({ from, recipient, subject, html, text: plainText });
    } else {
      await sendViaSmtp({ from, recipient, subject, html, text: plainText });
    }
    logger.info('Email sent', { provider, to: recipient.email, subject });
  } catch (error) {
    logger.error('Failed to send email', {
      provider,
      to: recipient.email,
      subject,
      code: error.code,
      error: error.message,
    });
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Email templates                                                            */
/* -------------------------------------------------------------------------- */

async function sendVerificationEmail(user, verificationUrl) {
  const expiryHours = env.EMAIL_VERIFICATION_EXPIRES_HOURS || 24;
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject: 'Verify your email — BERA FASHION',
    text: `Welcome to BERA FASHION, ${user.name}! Verify your email here: ${verificationUrl}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto">
        <h2>Welcome to BERA FASHION, ${escapeHtml(user.name)}!</h2>
        <p>Please verify your email address to get started:</p>
        <a href="${escapeHtml(verificationUrl)}" style="background:#000;color:#fff;padding:12px 24px;text-decoration:none;border-radius:4px;display:inline-block">Verify Email</a>
        <p style="margin-top:16px;color:#666">Link expires in ${expiryHours} hour${expiryHours === 1 ? '' : 's'}. If you didn't create an account, ignore this email.</p>
      </div>`,
  });
}

async function sendVerificationOtpEmail(user, otp) {
  const expiryMinutes = env.OTP_EXPIRES_IN_MINUTES || 10;
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject: 'Your BERA FASHION verification code',
    text: `Hi ${user.name}, your BERA FASHION verification code is ${otp}. It expires in ${expiryMinutes} minutes.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;border:1px solid #eee;border-radius:8px">
        <h2 style="margin-top:0">Verify your BERA FASHION account</h2>
        <p>Hi ${escapeHtml(user.name)}, use this 6-digit code to verify your email address:</p>
        <p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#f5f5f5;padding:16px;text-align:center;border-radius:6px">${escapeHtml(otp)}</p>
        <p style="color:#666">This code expires in ${expiryMinutes} minute${expiryMinutes === 1 ? '' : 's'}. If you did not sign up, you can safely ignore this email.</p>
      </div>`,
  });
}

async function sendPasswordResetEmail(user, resetUrl) {
  const expiryMinutes = env.PASSWORD_RESET_TOKEN_EXPIRES_IN_MINUTES || 30;
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject: 'Reset your password — BERA FASHION',
    text: `Hi ${user.name}, reset your password using this link (expires in ${expiryMinutes} minutes): ${resetUrl}`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto">
        <h2>Password Reset Request</h2>
        <p>Hi ${escapeHtml(user.name)},</p>
        <p>Click below to reset your password:</p>
        <a href="${escapeHtml(resetUrl)}" style="background:#000;color:#fff;padding:12px 24px;text-decoration:none;border-radius:4px;display:inline-block">Reset Password</a>
        <p style="margin-top:16px;color:#666">This link expires in ${expiryMinutes} minutes. If you didn't request this, please ignore this email.</p>
      </div>`,
  });
}

async function sendWelcomeEmail(user) {
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject: 'Welcome to BERA FASHION!',
    text: `You're all set, ${user.name}! Your email has been verified. Visit ${env.FRONTEND_URL} to start shopping.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto">
        <h2>You're all set, ${escapeHtml(user.name)}!</h2>
        <p>Your email has been verified. Start exploring our latest collection:</p>
        <a href="${escapeHtml(env.FRONTEND_URL)}" style="background:#000;color:#fff;padding:12px 24px;text-decoration:none;border-radius:4px;display:inline-block">Shop Now</a>
      </div>`,
  });
}

async function sendOrderConfirmationEmail(user, order) {
  const itemsList = order.items
    .map((item) => `<tr><td>${escapeHtml(item.name)} (${escapeHtml(item.size)} ${escapeHtml(item.color)})</td><td>${escapeHtml(item.quantity)}</td><td>&#2547;${escapeHtml(item.totalPrice)}</td></tr>`)
    .join('');

  await sendEmail({
    to: { email: user.email, name: user.name },
    subject: `Order Confirmed — ${order.orderNumber}`,
    text: `Hi ${user.name}, your order ${order.orderNumber} has been placed. Total: BDT ${order.pricing.total}.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto">
        <h2>Order Confirmed!</h2>
        <p>Hi ${escapeHtml(user.name)}, your order <strong>${escapeHtml(order.orderNumber)}</strong> has been placed.</p>
        <table border="1" cellpadding="8" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Item</th><th>Qty</th><th>Price</th></tr></thead>
          <tbody>${itemsList}</tbody>
        </table>
        <p><strong>Subtotal:</strong> &#2547;${escapeHtml(order.pricing.subtotal)}</p>
        <p><strong>Shipping:</strong> &#2547;${escapeHtml(order.pricing.shippingCharge)}</p>
        <p><strong>Discount:</strong> &#2547;${escapeHtml(order.pricing.discountAmount)}</p>
        <p><strong>Total:</strong> &#2547;${escapeHtml(order.pricing.total)}</p>
        <p><strong>Payment:</strong> ${order.paymentMethod === 'cod' ? 'Cash on Delivery' : 'Online Payment'}</p>
      </div>`,
  });
}

async function sendLowStockAlertEmail(adminEmail, products) {
  const rows = products
    .map((variant) => `<tr><td>${escapeHtml(variant.product?.name)}</td><td>${escapeHtml(variant.sku)}</td><td style="color:${variant.stock === 0 ? 'red' : 'orange'}">${escapeHtml(variant.stock)}</td><td>${escapeHtml(variant.lowStockThreshold)}</td></tr>`)
    .join('');

  await sendEmail({
    to: adminEmail,
    subject: `Low Stock Alert — ${products.length} variants need attention`,
    text: `${products.length} product variants are low or out of stock.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:700px;margin:auto">
        <h2>Low Stock Alert</h2>
        <table border="1" cellpadding="8" style="width:100%;border-collapse:collapse">
          <thead><tr><th>Product</th><th>SKU</th><th>Stock</th><th>Threshold</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`,
  });
}

async function sendDailyReportEmail(adminEmail, reportData) {
  const reportDate = reportData.reportDate
    ? new Date(`${reportData.reportDate}T12:00:00+06:00`)
    : new Date();
  const formattedDate = reportDate.toLocaleDateString('en-BD', { timeZone: 'Asia/Dhaka' });

  await sendEmail({
    to: adminEmail,
    subject: `Daily Report — ${formattedDate}`,
    text: `Daily Report (${formattedDate}): ${reportData.ordersToday} orders, BDT ${reportData.revenueToday} revenue.`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto">
        <h2>Daily Sales Report</h2>
        <p>Date: ${escapeHtml(formattedDate)}</p>
        <ul>
          <li><strong>Orders Today:</strong> ${escapeHtml(reportData.ordersToday)}</li>
          <li><strong>Revenue Today:</strong> &#2547;${escapeHtml(reportData.revenueToday)}</li>
          <li><strong>New Customers:</strong> ${escapeHtml(reportData.newCustomersToday)}</li>
          <li><strong>Delivered Orders:</strong> ${escapeHtml(reportData.deliveredOrders)}</li>
          <li><strong>Cancelled Orders:</strong> ${escapeHtml(reportData.cancelledOrders)}</li>
        </ul>
      </div>`,
  });
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                                */
/* -------------------------------------------------------------------------- */

// Used by `npm run email:check` to verify credentials before deploying.
async function checkConfiguration() {
  const from = getSender();

  if (provider === 'smtp') {
    await smtpTransport.verify();
  } else {
    await axios.get(BREVO_ACCOUNT_URL, {
      headers: { 'api-key': env.BREVO_API_KEY },
      timeout: REQUEST_TIMEOUT_MS,
    });
  }

  return {
    provider,
    from: from.email,
    host: provider === 'smtp' ? `${env.SMTP_HOST}:${env.SMTP_PORT}` : 'api.brevo.com',
  };
}

function getProvider() {
  return provider;
}

module.exports = {
  sendEmail,
  sendVerificationEmail,
  sendVerificationOtpEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
  sendOrderConfirmationEmail,
  sendLowStockAlertEmail,
  sendDailyReportEmail,
  checkConfiguration,
  getProvider,
};
