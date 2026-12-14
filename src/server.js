'use strict';

const app = require('./app');
const env = require('./config/env');
const { connectDB } = require('./config/db');
const { migrateLegacyUserRoles } = require('./modules/auth/roleMigration');
const logger = require('./utils/logger');
const { initJobs } = require('./jobs/index');

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Promise Rejection', { reason: String(reason) });
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception — shutting down', { error: err.message, stack: err.stack });
  process.exit(1);
});

async function listenWithPortFallback(startPort, maxAttempts = 10) {
  let port = startPort;
  const allowFallback = !env.IS_PRODUCTION;

  for (let attempt = 0; attempt < (allowFallback ? maxAttempts : 1); attempt += 1, port += 1) {
    try {
      const server = await new Promise((resolve, reject) => {
        const srv = app.listen(port, () => resolve(srv));
        srv.once('error', (err) => reject(err));
      });
      return { server, port };
    } catch (err) {
      if (allowFallback && err.code === 'EADDRINUSE' && attempt < maxAttempts - 1) {
        logger.warn(`Port ${port} is in use, trying port ${port + 1}...`);
        continue;
      }
      throw err;
    }
  }
  throw new Error(`No available port found starting at ${startPort}`);
}

function syncLocalPortUrls(initialPort, boundPort) {
  if (initialPort === boundPort) return;
  const from = `:${initialPort}`;
  const to = `:${boundPort}`;
  env.PORT = boundPort;
  if (typeof env.APP_URL === 'string' && env.APP_URL.includes(from)) {
    env.APP_URL = env.APP_URL.replace(from, to);
  }
  for (const key of ['GOOGLE_CALLBACK_URL', 'SSLCOMMERZ_SUCCESS_URL', 'SSLCOMMERZ_FAIL_URL', 'SSLCOMMERZ_CANCEL_URL', 'SSLCOMMERZ_IPN_URL']) {
    if (typeof env[key] === 'string' && env[key].includes(from)) {
      env[key] = env[key].replace(from, to);
    }
  }
}

async function bootstrap() {
  try {
    await connectDB();
    const migratedRoles = await migrateLegacyUserRoles();
    if (migratedRoles) logger.info(`Migrated ${migratedRoles} legacy accounts to customer/admin roles.`);

    const initialPort = env.PORT;
    const { server, port: boundPort } = await listenWithPortFallback(initialPort);
    syncLocalPortUrls(initialPort, boundPort);

    logger.info(`BERA FASHION Backend running on port ${boundPort}`);
    logger.info(`   Environment : ${env.NODE_ENV}`);
    logger.info(`   API Base    : ${env.APP_URL}/api/v1`);
    if (env.SWAGGER_ENABLED) logger.info(`   API Docs    : ${env.APP_URL}/api-docs`);

    initJobs();

    const shutdown = (signal) => {
      logger.info(`${signal} received — shutting down gracefully`);
      server.close(async () => {
        logger.info('HTTP server closed');
        try {
          const mongoose = require('mongoose');
          await mongoose.connection.close();
          logger.info('MongoDB connection closed');
        } catch {}
        process.exit(0);
      });
      // Force exit after shutdown timeout.
      setTimeout(() => { logger.error('Forced shutdown after timeout'); process.exit(1); }, 10_000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (err) {
    logger.error('Failed to start server', { error: err.message, stack: err.stack });
    process.exit(1);
  }
}

bootstrap();
