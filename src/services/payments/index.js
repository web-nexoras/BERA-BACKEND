'use strict';

const { StatusCodes } = require('http-status-codes');
const AppError = require('../../utils/AppError');
const sslcommerzProvider = require('./sslcommerz.provider');

const providers = new Map([[sslcommerzProvider.name, sslcommerzProvider]]);

function registerPaymentProvider(name, provider) {
  if (!name || !provider || typeof provider.initPayment !== 'function' || typeof provider.verifyCallback !== 'function') {
    throw new Error('Invalid payment provider implementation');
  }
  providers.set(String(name).toLowerCase(), provider);
}

function getPaymentProvider(name = 'sslcommerz') {
  const key = String(name || 'sslcommerz').trim().toLowerCase();
  const provider = providers.get(key);
  if (!provider) {
    throw new AppError(`Payment provider "${key}" is not supported.`, StatusCodes.BAD_REQUEST);
  }
  return provider;
}

function listPaymentProviders() {
  return Array.from(providers.keys());
}

module.exports = {
  registerPaymentProvider,
  getPaymentProvider,
  listPaymentProviders,
};
