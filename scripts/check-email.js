'use strict';

const env = require('../src/config/env');
const emailService = require('../src/services/email.service');

/**
 * Verifies the configured email provider and optionally sends a test email.
 * Usage:
 *   npm run email:check
 *   node scripts/check-email.js --to user@example.com
 */
async function main() {
  const toFlagIndex = process.argv.indexOf('--to');
  const testRecipient = toFlagIndex !== -1 ? process.argv[toFlagIndex + 1] : null;

  const info = await emailService.checkConfiguration();
  console.log('Email configuration verified:', info);

  if (testRecipient) {
    await emailService.sendEmail({
      to: testRecipient,
      subject: 'BERA FASHION — Email Delivery Test',
      text: `Email delivery test succeeded via ${info.provider} (${info.host}).`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto">
          <h2>Email Delivery Test</h2>
          <p>Your <strong>BERA FASHION</strong> email configuration is working properly.</p>
          <p><strong>Provider:</strong> ${info.provider}</p>
          <p><strong>Host:</strong> ${info.host}</p>
          <p><strong>From:</strong> ${info.from}</p>
        </div>
      `,
    });
    console.log(`Test email sent to: ${testRecipient}`);
  }
}

main().catch((error) => {
  console.error('Email check failed:', error.message);
  if (env.IS_DEVELOPMENT) console.error(error);
  process.exit(1);
});
