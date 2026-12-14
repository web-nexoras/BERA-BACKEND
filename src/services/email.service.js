'use strict';

/**
 * Email Delivery Service
 * ----------------------
 * Supports two email providers (selected once at startup in `src/config/env.js`):
 *   1. Brevo HTTP API — used when `BREVO_API_KEY` is configured (or `EMAIL_PROVIDER=brevo`).
 *   2. SMTP           — used otherwise (Gmail App Password or any standard SMTP server).
 *
 * Includes full HTML5 document layout, plain-text multipart parity, Reply-To,
 * and transactional headers to minimize false-positive spam filtering.
 */

const nodemailer = require('nodemailer');
const axios = require('axios');
const env = require('../config/env');
const logger = require('../utils/logger');

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const BREVO_ACCOUNT_URL = 'https://api.brevo.com/v3/account';
const REQUEST_TIMEOUT_MS = 6_500;

const provider = env.EMAIL_PROVIDER_SELECTED;
const hasSmtpCredentials = Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
const hasBrevoCredentials = Boolean(env.BREVO_API_KEY && (env.EMAIL_FROM || env.SMTP_USER));

function createSmtpTransport(port = env.SMTP_PORT) {
  if (!hasSmtpCredentials) return null;
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS.replace(/\s+/g, ''),
    },
    connectionTimeout: REQUEST_TIMEOUT_MS,
    greetingTimeout: REQUEST_TIMEOUT_MS,
    socketTimeout: REQUEST_TIMEOUT_MS,
  });
}

// Gmail App Passwords are often pasted with spaces; strip whitespace so SMTP auth succeeds.
const smtpTransport = createSmtpTransport(env.SMTP_PORT);
const smtpSslFallbackTransport = env.SMTP_PORT !== 465 ? createSmtpTransport(465) : null;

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
  const email = env.EMAIL_FROM || env.SMTP_USER || '';
  if (!email) {
    throw new Error('EMAIL_FROM is not configured. Set it to a verified sender address.');
  }
  return { name: env.EMAIL_FROM_NAME || 'BERA FASHION', email };
}

function normalizeRecipient(to) {
  const email = typeof to === 'string' ? to.trim() : to?.email?.trim();
  if (!email) {
    throw new Error('An email recipient address is required.');
  }
  const name = typeof to === 'string' ? undefined : to?.name;
  return { email, name };
}

function wrapEmailLayout(title, bodyHtml) {
  const supportEmail = escapeHtml(env.EMAIL_SUPPORT_ADDRESS || 'support@berafashion.com');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:24px 12px;background-color:#faf7f8;font-family:Arial,Helvetica,sans-serif;color:#2b2b35;line-height:1.6;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #ece6e8;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="padding:20px 28px;background-color:#72203b;color:#ffffff;">
        <span style="font-size:20px;font-weight:700;letter-spacing:0.06em;">BERA FASHION</span>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        ${bodyHtml}
      </td>
    </tr>
    <tr>
      <td style="padding:18px 28px;background-color:#fcfaf9;border-top:1px solid #f0eaec;font-size:12px;color:#6d6d7b;">
        <p style="margin:0 0 4px;">BERA FASHION · Banani, Dhaka 1213, Bangladesh</p>
        <p style="margin:0;">Need help? Contact us at <a href="mailto:${supportEmail}" style="color:#72203b;text-decoration:none;">${supportEmail}</a></p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendViaBrevo({ from, recipient, subject, html, text }) {
  const payload = {
    sender: { name: from.name, email: from.email },
    replyTo: { name: from.name, email: env.EMAIL_SUPPORT_ADDRESS || from.email },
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

async function sendViaSmtp({ from, recipient, subject, html, text }, transport = smtpTransport) {
  if (!transport) {
    throw new Error('SMTP transport is not configured.');
  }
  const replyToAddress = env.EMAIL_SUPPORT_ADDRESS || from.email;
  await transport.sendMail({
    from: { name: from.name, address: from.email },
    replyTo: replyToAddress,
    to: recipient.name ? { name: recipient.name, address: recipient.email } : recipient.email,
    envelope: {
      from: from.email,
      to: recipient.email,
    },
    headers: {
      'X-Auto-Response-Suppress': 'OOF, AutoReply',
    },
    subject,
    html,
    text,
  });
}

function isSmtpNetworkError(error) {
  const code = String(error?.code || '').toUpperCase();
  const msg = String(error?.message || '').toLowerCase();
  return (
    ['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ESOCKET', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code) ||
    msg.includes('timeout') ||
    msg.includes('connection')
  );
}

/**
 * Sends a single email using the active provider (`brevo` or `smtp`) with resilient fallbacks.
 */
async function sendEmail({ to, subject, html, text }) {
  const from = getSender();
  const recipient = normalizeRecipient(to);
  const plainText = text || subject;
  const msg = { from, recipient, subject, html, text: plainText };

  try {
    if (provider === 'brevo') {
      try {
        await sendViaBrevo(msg);
      } catch (brevoErr) {
        if (env.EMAIL_PROVIDER === 'auto' && smtpTransport) {
          logger.warn('Brevo failed, falling back to SMTP', { error: brevoErr.message });
          await sendViaSmtp(msg, smtpTransport);
        } else {
          throw brevoErr;
        }
      }
    } else {
      try {
        await sendViaSmtp(msg, smtpTransport);
      } catch (smtpErr) {
        if (isSmtpNetworkError(smtpErr) && smtpSslFallbackTransport) {
          logger.warn(`SMTP port ${env.SMTP_PORT} failed (${smtpErr.code || smtpErr.message}); retrying SSL port 465`);
          try {
            await sendViaSmtp(msg, smtpSslFallbackTransport);
          } catch (sslErr) {
            if (env.EMAIL_PROVIDER === 'auto' && hasBrevoCredentials) {
              logger.warn('SMTP port 465 failed, falling back to Brevo HTTP API', { error: sslErr.message });
              await sendViaBrevo(msg);
            } else {
              throw sslErr;
            }
          }
        } else if (env.EMAIL_PROVIDER === 'auto' && hasBrevoCredentials) {
          logger.warn('SMTP delivery failed, falling back to Brevo HTTP API', { error: smtpErr.message });
          await sendViaBrevo(msg);
        } else {
          throw smtpErr;
        }
      }
    }
    logger.info('Email sent', { provider, to: recipient.email, subject });
  } catch (error) {
    logger.error('Failed to send email', {
      provider,
      to: recipient.email,
      subject,
      code: error.code,
      error: error.message,
      hint: provider === 'smtp' && isSmtpNetworkError(error)
        ? 'Cloud hosts (e.g. Render) often block SMTP 587/465; configure BREVO_API_KEY + EMAIL_FROM to send over HTTPS 443.'
        : undefined,
    });
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Email templates                                                            */
/* -------------------------------------------------------------------------- */

async function sendVerificationEmail(user, verificationUrl) {
  const expiryHours = env.EMAIL_VERIFICATION_EXPIRES_HOURS || 24;
  const subject = 'Verify your email address — BERA FASHION';
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject,
    text: `Welcome to BERA FASHION, ${user.name}! Please verify your email address: ${verificationUrl}\n\nThis link expires in ${expiryHours} hour${expiryHours === 1 ? '' : 's'}.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Welcome to BERA FASHION, ${escapeHtml(user.name)}!</h2>
        <p style="margin:0 0 20px;color:#3f3f4b;">Please verify your email address to activate your account:</p>
        <p style="margin:0 0 20px;">
          <a href="${escapeHtml(verificationUrl)}" style="background:#72203b;color:#ffffff;padding:12px 24px;text-decoration:none;border-radius:6px;display:inline-block;font-weight:bold;">Verify Email</a>
        </p>
        <p style="margin:0;color:#6d6d7b;font-size:13px;">This link expires in ${expiryHours} hour${expiryHours === 1 ? '' : 's'}. If you didn't create an account, you can safely ignore this message.</p>
      `,
    ),
  });
}

async function sendVerificationOtpEmail(user, otp) {
  const expiryMinutes = env.OTP_EXPIRES_IN_MINUTES || 10;
  const subject = `BERA FASHION verification code: ${otp}`;
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject,
    text: `Hi ${user.name},\n\nYour BERA FASHION verification code is: ${otp}\n\nEnter this 6-digit code in the signup form to verify your email address. It expires in ${expiryMinutes} minutes.\n\nIf you did not create an account, you can safely ignore this email.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Verify your email address</h2>
        <p style="margin:0 0 16px;color:#3f3f4b;">Hi ${escapeHtml(user.name)}, please enter the following 6-digit verification code to complete your registration:</p>
        <div style="margin:20px 0;padding:16px;background-color:#fdf2f6;border:1px solid #f5c6d8;border-radius:8px;text-align:center;">
          <span style="font-size:28px;font-weight:700;letter-spacing:8px;color:#72203b;font-family:'Courier New',Courier,monospace;">${escapeHtml(otp)}</span>
        </div>
        <p style="margin:0;color:#6d6d7b;font-size:13px;">This code is valid for ${expiryMinutes} minute${expiryMinutes === 1 ? '' : 's'}. If you did not sign up for BERA FASHION, please ignore this email.</p>
      `,
    ),
  });
}

async function sendPasswordResetEmail(user, resetUrl) {
  const expiryMinutes = env.PASSWORD_RESET_TOKEN_EXPIRES_IN_MINUTES || 30;
  const subject = 'Reset your password — BERA FASHION';
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject,
    text: `Hi ${user.name},\n\nReset your BERA FASHION password using this link (expires in ${expiryMinutes} minutes): ${resetUrl}\n\nIf you did not request a password reset, please ignore this email.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Password Reset Request</h2>
        <p style="margin:0 0 16px;color:#3f3f4b;">Hi ${escapeHtml(user.name)}, click the button below to choose a new password:</p>
        <p style="margin:0 0 20px;">
          <a href="${escapeHtml(resetUrl)}" style="background:#72203b;color:#ffffff;padding:12px 24px;text-decoration:none;border-radius:6px;display:inline-block;font-weight:bold;">Reset Password</a>
        </p>
        <p style="margin:0;color:#6d6d7b;font-size:13px;">This link expires in ${expiryMinutes} minutes. If you didn't request this, you can safely ignore this email.</p>
      `,
    ),
  });
}

async function sendWelcomeEmail(user) {
  const subject = 'Welcome to BERA FASHION';
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject,
    text: `You're all set, ${user.name}! Your email has been verified. Visit ${env.FRONTEND_URL} to explore our collection.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Welcome, ${escapeHtml(user.name)}!</h2>
        <p style="margin:0 0 20px;color:#3f3f4b;">Your email address is verified and your account is ready. Explore our latest collection anytime.</p>
        <p style="margin:0;">
          <a href="${escapeHtml(env.FRONTEND_URL)}" style="background:#72203b;color:#ffffff;padding:12px 24px;text-decoration:none;border-radius:6px;display:inline-block;font-weight:bold;">Shop Now</a>
        </p>
      `,
    ),
  });
}

async function sendOrderConfirmationEmail(user, order) {
  const itemsList = order.items
    .map((item) => `<tr><td style="padding:8px;border:1px solid #ece6e8;">${escapeHtml(item.name)} (${escapeHtml(item.size)} ${escapeHtml(item.color)})</td><td style="padding:8px;border:1px solid #ece6e8;">${escapeHtml(item.quantity)}</td><td style="padding:8px;border:1px solid #ece6e8;">&#2547;${escapeHtml(item.totalPrice)}</td></tr>`)
    .join('');

  const subject = `Order Confirmed — ${order.orderNumber}`;
  await sendEmail({
    to: { email: user.email, name: user.name },
    subject,
    text: `Hi ${user.name}, your order ${order.orderNumber} has been placed. Total: BDT ${order.pricing.total}.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Order Confirmed</h2>
        <p style="margin:0 0 16px;color:#3f3f4b;">Hi ${escapeHtml(user.name)}, your order <strong>${escapeHtml(order.orderNumber)}</strong> has been placed.</p>
        <table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:16px;">
          <thead>
            <tr style="background:#fcfaf9;">
              <th align="left" style="padding:8px;border:1px solid #ece6e8;">Item</th>
              <th align="left" style="padding:8px;border:1px solid #ece6e8;">Qty</th>
              <th align="left" style="padding:8px;border:1px solid #ece6e8;">Price</th>
            </tr>
          </thead>
          <tbody>${itemsList}</tbody>
        </table>
        <p style="margin:4px 0;"><strong>Subtotal:</strong> &#2547;${escapeHtml(order.pricing.subtotal)}</p>
        <p style="margin:4px 0;"><strong>Shipping:</strong> &#2547;${escapeHtml(order.pricing.shippingCharge)}</p>
        <p style="margin:4px 0;"><strong>Discount:</strong> &#2547;${escapeHtml(order.pricing.discountAmount)}</p>
        <p style="margin:8px 0 4px;font-size:16px;"><strong>Total:</strong> &#2547;${escapeHtml(order.pricing.total)}</p>
        <p style="margin:8px 0 0;color:#6d6d7b;font-size:13px;"><strong>Payment:</strong> ${order.paymentMethod === 'cod' ? 'Cash on Delivery' : 'Online Payment'}</p>
      `,
    ),
  });
}

async function sendLowStockAlertEmail(adminEmail, products) {
  const rows = products
    .map((variant) => `<tr><td style="padding:8px;border:1px solid #ece6e8;">${escapeHtml(variant.product?.name)}</td><td style="padding:8px;border:1px solid #ece6e8;">${escapeHtml(variant.sku)}</td><td style="padding:8px;border:1px solid #ece6e8;color:${variant.stock === 0 ? '#dc2626' : '#d97706'}">${escapeHtml(variant.stock)}</td><td style="padding:8px;border:1px solid #ece6e8;">${escapeHtml(variant.lowStockThreshold)}</td></tr>`)
    .join('');

  const subject = `Low Stock Alert — ${products.length} variants need attention`;
  await sendEmail({
    to: adminEmail,
    subject,
    text: `${products.length} product variants are low or out of stock.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Low Stock Alert</h2>
        <table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
          <thead>
            <tr style="background:#fcfaf9;">
              <th align="left" style="padding:8px;border:1px solid #ece6e8;">Product</th>
              <th align="left" style="padding:8px;border:1px solid #ece6e8;">SKU</th>
              <th align="left" style="padding:8px;border:1px solid #ece6e8;">Stock</th>
              <th align="left" style="padding:8px;border:1px solid #ece6e8;">Threshold</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `,
    ),
  });
}

async function sendDailyReportEmail(adminEmail, reportData) {
  const reportDate = reportData.reportDate
    ? new Date(`${reportData.reportDate}T12:00:00+06:00`)
    : new Date();
  const formattedDate = reportDate.toLocaleDateString('en-BD', { timeZone: 'Asia/Dhaka' });
  const subject = `Daily Sales Report — ${formattedDate}`;

  await sendEmail({
    to: adminEmail,
    subject,
    text: `Daily Report (${formattedDate}): ${reportData.ordersToday} orders, BDT ${reportData.revenueToday} revenue.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Daily Sales Report</h2>
        <p style="margin:0 0 12px;color:#6d6d7b;">Date: ${escapeHtml(formattedDate)}</p>
        <ul style="margin:0;padding-left:20px;">
          <li><strong>Orders Today:</strong> ${escapeHtml(reportData.ordersToday)}</li>
          <li><strong>Revenue Today:</strong> &#2547;${escapeHtml(reportData.revenueToday)}</li>
          <li><strong>New Customers:</strong> ${escapeHtml(reportData.newCustomersToday)}</li>
          <li><strong>Delivered Orders:</strong> ${escapeHtml(reportData.deliveredOrders)}</li>
          <li><strong>Cancelled Orders:</strong> ${escapeHtml(reportData.cancelledOrders)}</li>
        </ul>
      `,
    ),
  });
}

async function sendPaymentSettingConfirmEmail(owner, {
  method,
  actorName,
  actorEmail,
  oldValueMasked,
  newValueMasked,
  confirmUrl,
  revokeUrl,
  ip,
  requestedAt,
}) {
  const methodLabel = String(method || '').toUpperCase();
  const subject = `Confirm payment settings change (${methodLabel}) — BERA FASHION`;
  await sendEmail({
    to: owner,
    subject,
    text: `${actorName || actorEmail} requested a change to ${methodLabel} payment settings (${oldValueMasked?.number || 'none'} -> ${newValueMasked?.number || 'none'}). Confirm within 30 minutes: ${confirmUrl} | If this was not you: ${revokeUrl}`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Confirm Payment Settings Change</h2>
        <p style="margin:0 0 12px;">Hello ${escapeHtml(owner.name || 'Admin')},</p>
        <p style="margin:0 0 14px;">A request was made to update your store's <strong>${escapeHtml(methodLabel)}</strong> payment configuration:</p>
        <ul style="margin:0 0 16px;padding-left:20px;">
          <li><strong>Requested by:</strong> ${escapeHtml(actorName || actorEmail)} (${escapeHtml(actorEmail)})</li>
          <li><strong>IP Address:</strong> ${escapeHtml(ip || 'Unknown')}</li>
          <li><strong>Time:</strong> ${escapeHtml(requestedAt ? new Date(requestedAt).toISOString() : new Date().toISOString())}</li>
          <li><strong>Old Number:</strong> ${escapeHtml(oldValueMasked?.number || 'Not set')} (${escapeHtml(oldValueMasked?.accountType || 'Personal')}, ${oldValueMasked?.enabled ? 'Enabled' : 'Disabled'})</li>
          <li><strong>New Number:</strong> ${escapeHtml(newValueMasked?.number || 'Not set')} (${escapeHtml(newValueMasked?.accountType || 'Personal')}, ${newValueMasked?.enabled ? 'Enabled' : 'Disabled'})</li>
        </ul>
        <p style="margin:0 0 16px;">The previous number will continue showing to customers until you confirm this single-use link (expires in 30 minutes):</p>
        <p style="margin:0 0 18px;">
          <a href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:12px 22px;background:#800000;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:700;">Confirm Payment Change</a>
        </p>
        <p style="margin:0;font-size:12px;color:#b91c1c;">
          If you did NOT request this change, click immediately to revoke it and lock payment settings:
          <a href="${escapeHtml(revokeUrl)}" style="color:#b91c1c;font-weight:700;">This wasn't me</a>
        </p>
      `,
    ),
  });
}

async function sendPaymentSettingAlertEmail(owner, {
  actorName,
  actorEmail,
  method,
  oldValueMasked,
  newValueMasked,
  revokeUrl,
  ip,
  requestedAt,
}) {
  const methodLabel = String(method || '').toUpperCase();
  const subject = `Security Notice: ${methodLabel} payment settings change requested`;
  await sendEmail({
    to: owner,
    subject,
    text: `Security alert: ${actorName || actorEmail} requested updating ${methodLabel} (${oldValueMasked?.number || 'none'} -> ${newValueMasked?.number || 'none'}) from IP ${ip || 'unknown'}. If unauthorized, click: ${revokeUrl}`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#800000;font-size:20px;">Admin Payment Settings Security Notice</h2>
        <p style="margin:0 0 12px;">A payment receiving number or QR change was initiated for <strong>${escapeHtml(methodLabel)}</strong>.</p>
        <ul style="margin:0 0 16px;padding-left:20px;">
          <li><strong>Actor:</strong> ${escapeHtml(actorName || '')} (${escapeHtml(actorEmail)})</li>
          <li><strong>IP Address:</strong> ${escapeHtml(ip || 'Unknown')}</li>
          <li><strong>Timestamp:</strong> ${escapeHtml(requestedAt ? new Date(requestedAt).toISOString() : new Date().toISOString())}</li>
          <li><strong>Previous:</strong> ${escapeHtml(oldValueMasked?.number || 'Not set')} (${oldValueMasked?.enabled ? 'Enabled' : 'Disabled'})</li>
          <li><strong>Proposed:</strong> ${escapeHtml(newValueMasked?.number || 'Not set')} (${newValueMasked?.enabled ? 'Enabled' : 'Disabled'})</li>
        </ul>
        <p style="margin:0;">
          <a href="${escapeHtml(revokeUrl)}" style="display:inline-block;padding:10px 18px;background:#b91c1c;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:700;">This wasn't me — Revoke &amp; Lock</a>
        </p>
      `,
    ),
  });
}

async function sendPaymentSubmittedEmail(user, order, attempt) {
  if (!user?.email) return;
  const subject = `Payment submitted for verification — ${order.orderNumber}`;
  await sendEmail({
    to: user,
    subject,
    text: `We received your ${attempt.provider} payment details (TrxID: ${attempt.trxId}) for order ${order.orderNumber} (BDT ${order.pricing.total}). Our team will verify and confirm before shipping.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Payment Submitted</h2>
        <p style="margin:0 0 12px;">We received your manual payment details for order <strong>${escapeHtml(order.orderNumber)}</strong>.</p>
        <ul style="margin:0 0 14px;padding-left:20px;">
          <li><strong>Method:</strong> ${escapeHtml(String(attempt.provider || '').toUpperCase())}</li>
          <li><strong>Transaction ID:</strong> ${escapeHtml(attempt.trxId || 'N/A')}</li>
          <li><strong>Order Total:</strong> &#2547;${escapeHtml(order.pricing.total)}</li>
        </ul>
        <p style="margin:0;color:#6d6d7b;">Our team verifies payments manually before dispatch.</p>
      `,
    ),
  });
}

async function sendPaymentVerifiedEmail(user, order, attempt) {
  if (!user?.email) return;
  const subject = `Payment verified — Order ${order.orderNumber}`;
  await sendEmail({
    to: user,
    subject,
    text: `Payment for order ${order.orderNumber} has been verified (Received BDT ${attempt?.receivedAmount ?? order.pricing.total}). Status: ${order.paymentStatus}.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#065f46;font-size:20px;">Payment Verified</h2>
        <p style="margin:0 0 12px;">Thank you! Your payment for order <strong>${escapeHtml(order.orderNumber)}</strong> is confirmed.</p>
        <p style="margin:0;">Amount verified: <strong>&#2547;${escapeHtml(attempt?.receivedAmount ?? order.pricing.total)}</strong></p>
      `,
    ),
  });
}

async function sendPaymentPartialEmail(user, order, attempt) {
  if (!user?.email) return;
  const balanceDue = Number(order.balanceDue ?? attempt?.balanceDue ?? 0);
  const subject = `Partial payment received — Balance due for ${order.orderNumber}`;
  await sendEmail({
    to: user,
    subject,
    text: `We received BDT ${order.receivedAmount || attempt?.receivedAmount || 0} for ${order.orderNumber}. Remaining balance due: BDT ${balanceDue}. Please submit a new Transaction ID for the remaining balance.`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#b45309;font-size:20px;">Partial Payment Received</h2>
        <p style="margin:0 0 12px;">We verified a partial payment for order <strong>${escapeHtml(order.orderNumber)}</strong>:</p>
        <ul style="margin:0 0 14px;padding-left:20px;">
          <li><strong>Order Total:</strong> &#2547;${escapeHtml(order.pricing.total)}</li>
          <li><strong>Received So Far:</strong> &#2547;${escapeHtml(order.receivedAmount)}</li>
          <li><strong>Balance Due:</strong> &#2547;${escapeHtml(balanceDue)}</li>
        </ul>
        <p style="margin:0;">Please submit a new Transaction ID for the remaining balance from your order page before we can ship your order.</p>
      `,
    ),
  });
}

async function sendPaymentRejectedEmail(user, order, attempt, retryUrl = '') {
  if (!user?.email) return;
  const subject = `Payment could not be verified — ${order.orderNumber}`;
  await sendEmail({
    to: user,
    subject,
    text: `Payment submission (TrxID: ${attempt?.trxId || 'N/A'}) for order ${order.orderNumber} was rejected: ${attempt?.rejectionReason || 'Verification mismatch'}. ${retryUrl ? `Submit again: ${retryUrl}` : ''}`,
    html: wrapEmailLayout(
      subject,
      `
        <h2 style="margin:0 0 12px;color:#b91c1c;font-size:20px;">Payment Verification Issue</h2>
        <p style="margin:0 0 12px;">Your payment submission for order <strong>${escapeHtml(order.orderNumber)}</strong> was not approved.</p>
        <p style="margin:0 0 14px;"><strong>Reason:</strong> ${escapeHtml(attempt?.rejectionReason || 'Please check your transaction details.')}</p>
        ${retryUrl ? `<p style="margin:0;"><a href="${escapeHtml(retryUrl)}" style="display:inline-block;padding:10px 18px;background:#800000;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:700;">Submit Payment Again</a></p>` : ''}
      `,
    ),
  });
}

async function sendOrderExpiringEmail(user, order) {
  if (!user?.email) return;
  const subject = `Payment window closing soon — ${order.orderNumber}`;
  await sendEmail({
    to: user,
    subject,
    text: `Your order ${order.orderNumber} (BDT ${order.pricing.total}) is still awaiting payment and will expire soon if payment is not submitted.`,
    html: wrapEmailLayout(
      subject,
      `<h2 style="margin:0 0 12px;color:#b45309;font-size:20px;">Complete Payment Before Expiry</h2><p style="margin:0;">Order <strong>${escapeHtml(order.orderNumber)}</strong> awaits payment of &#2547;${escapeHtml(order.pricing.total)}. Please submit your Transaction ID before the payment window expires.</p>`,
    ),
  });
}

async function sendOrderExpiredEmail(user, order) {
  if (!user?.email) return;
  const subject = `Order expired — ${order.orderNumber}`;
  await sendEmail({
    to: user,
    subject,
    text: `Order ${order.orderNumber} expired because payment was not completed within the payment window. Reserved items have been released.`,
    html: wrapEmailLayout(
      subject,
      `<h2 style="margin:0 0 12px;color:#1b1b23;font-size:20px;">Order Expired</h2><p style="margin:0;">Order <strong>${escapeHtml(order.orderNumber)}</strong> has expired and reserved stock was released. You can place a new order anytime.</p>`,
    ),
  });
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                                */
/* -------------------------------------------------------------------------- */

// Used by `npm run email:check` to verify credentials before deploying.
async function checkConfiguration() {
  const from = getSender();
  const report = {
    provider,
    from: from.email,
    fromName: from.name,
    host: provider === 'smtp' ? `${env.SMTP_HOST}:${env.SMTP_PORT}` : 'api.brevo.com',
    brevo: { configured: hasBrevoCredentials, ok: false },
    smtp: { configured: hasSmtpCredentials, ok: false, host: `${env.SMTP_HOST}:${env.SMTP_PORT}` },
  };

  if (hasBrevoCredentials) {
    try {
      const resp = await axios.get(BREVO_ACCOUNT_URL, {
        headers: { 'api-key': env.BREVO_API_KEY },
        timeout: REQUEST_TIMEOUT_MS,
      });
      report.brevo = {
        configured: true,
        ok: true,
        accountEmail: resp.data?.email || undefined,
      };
    } catch (error) {
      const status = error.response?.status;
      const errCode = error.response?.data?.code;
      const msg = error.response?.data?.message || error.message;
      // Scoped transactional API keys authenticate (not 401) and return 403 permission_denied on /v3/account.
      if (status === 403 && (errCode === 'permission_denied' || /not authorized for resource/i.test(String(msg)))) {
        report.brevo = {
          configured: true,
          ok: true,
          scope: 'transactional-email-only',
        };
      } else {
        report.brevo = {
          configured: true,
          ok: false,
          error: msg,
        };
      }
    }
  }

  if (hasSmtpCredentials) {
    try {
      await smtpTransport.verify();
      report.smtp = {
        configured: true,
        ok: true,
        host: `${env.SMTP_HOST}:${env.SMTP_PORT}`,
        user: env.SMTP_USER,
      };
    } catch (error) {
      report.smtp = {
        configured: true,
        ok: false,
        host: `${env.SMTP_HOST}:${env.SMTP_PORT}`,
        error: error.message,
      };
    }
  }

  const activeResult = provider === 'smtp' ? report.smtp : report.brevo;
  if (!activeResult.ok) {
    throw new Error(activeResult.error || `Primary provider "${provider}" is not properly configured.`);
  }

  return report;
}

function getProvider() {
  return provider;
}

module.exports = {
  escapeHtml,
  sendEmail,
  sendViaBrevo,
  sendViaSmtp,
  getSender,
  sendVerificationEmail,
  sendVerificationOtpEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
  sendOrderConfirmationEmail,
  sendLowStockAlertEmail,
  sendDailyReportEmail,
  sendPaymentSettingConfirmEmail,
  sendPaymentSettingAlertEmail,
  sendPaymentSubmittedEmail,
  sendPaymentVerifiedEmail,
  sendPaymentPartialEmail,
  sendPaymentRejectedEmail,
  sendOrderExpiringEmail,
  sendOrderExpiredEmail,
  checkConfiguration,
  getProvider,
};
