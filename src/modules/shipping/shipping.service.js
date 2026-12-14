'use strict';

const { StatusCodes } = require('http-status-codes');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');
const ShippingZone = require('./shipping.model');
const env = require('../../config/env');
const Settings = require('../admin/settings.model');

const getShippingCharge = async (district, area = '') => {
  const normalizedDistrict = String(district || '').trim().toLowerCase();
  const normalizedArea = String(area || '').trim().toLowerCase();
  const settings = await Settings.getSettings();

  const insideDistricts = new Set(
    (Array.isArray(settings.insideDhakaDistricts) && settings.insideDhakaDistricts.length > 0
      ? settings.insideDhakaDistricts
      : ['Dhaka']
    )
      .map((item) => String(item || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const insideAreas = new Set(
    (Array.isArray(settings.insideDhakaAreas) ? settings.insideDhakaAreas : [])
      .map((item) => String(item || '').trim().toLowerCase())
      .filter(Boolean),
  );

  // Check active custom ShippingZone if configured explicitly
  const customZone = normalizedDistrict
    ? await ShippingZone.findOne({ isActive: true, districts: normalizedDistrict })
      .collation({ locale: 'en', strength: 2 })
      .lean()
    : null;

  const isInsideByConfig =
    insideDistricts.has(normalizedDistrict)
    || (Boolean(normalizedArea) && insideAreas.has(normalizedArea));

  if (isInsideByConfig) {
    const insideCharge = Number.isFinite(Number(settings.deliveryChargeInsideDhaka))
      ? Number(settings.deliveryChargeInsideDhaka)
      : Number(env.SHIPPING_CHARGE_INSIDE_DHAKA ?? 80);
    return {
      zone: customZone || null,
      zoneName: 'Inside Dhaka',
      isInsideDhaka: true,
      charge: insideCharge,
      estimatedDays: customZone?.estimatedDays || '1-2 days',
    };
  }

  if (customZone) {
    return {
      zone: customZone,
      zoneName: customZone.name,
      isInsideDhaka: /inside\s+dhaka/i.test(customZone.name),
      charge: customZone.charge,
      estimatedDays: customZone.estimatedDays,
    };
  }

  const outsideCharge = Number.isFinite(Number(settings.deliveryChargeOutsideDhaka))
    ? Number(settings.deliveryChargeOutsideDhaka)
    : Number(env.SHIPPING_CHARGE_OUTSIDE_DHAKA ?? 150);

  return {
    zone: null,
    zoneName: 'Outside Dhaka',
    isInsideDhaka: false,
    charge: outsideCharge,
    estimatedDays: '3-5 days',
  };
};

const getShippingZones = async () => ShippingZone.find({ isActive: true }).sort({ name: 1 }).lean();

const createZone = async (data) => {
  const existing = await ShippingZone.findOne({ name: data.name });
  if (existing) throw new AppError(`A shipping zone named "${data.name}" already exists.`, StatusCodes.CONFLICT);
  const zone = await ShippingZone.create(data);
  logger.info('Shipping zone created', { name: zone.name, id: zone._id });
  return zone;
};

const updateZone = async (id, data) => {
  const zone = await ShippingZone.findByIdAndUpdate(
    id,
    { $set: data },
    { returnDocument: 'after', runValidators: true },
  );
  if (!zone) throw new AppError('Shipping zone not found.', StatusCodes.NOT_FOUND);
  logger.info('Shipping zone updated', { id, changes: Object.keys(data) });
  return zone;
};

// Deactivate instead of deleting.
const deleteZone = async (id) => {
  const zone = await ShippingZone.findByIdAndUpdate(
    id,
    { isActive: false },
    { returnDocument: 'after' },
  );
  if (!zone) throw new AppError('Shipping zone not found.', StatusCodes.NOT_FOUND);
  logger.info('Shipping zone deactivated', { id, name: zone.name });
  return zone;
};

module.exports = { getShippingCharge, getShippingZones, createZone, updateZone, deleteZone };
