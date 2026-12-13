'use strict';

const { StatusCodes } = require('http-status-codes');
const User = require('../auth/auth.model');
const Address = require('./user.model');
const { uploadImage, deleteImage } = require('../../config/cloudinary');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');

async function getProfile(userId) {
  const user = await User.findById(userId).lean();
  if (!user) throw new AppError('User not found', StatusCodes.NOT_FOUND);
  return user;
}

async function updateProfile(userId, data) {
  const payload = { ...data };
  if (payload.phone === '') payload.phone = null;
  const user = await User.findByIdAndUpdate(
    userId,
    payload,
    { returnDocument: 'after', runValidators: true },
  );
  if (!user) throw new AppError('User not found', StatusCodes.NOT_FOUND);
  return user;
}

async function uploadAvatar(userId, file) {
  const user = await User.findById(userId).select('+avatarPublicId');
  if (!user) throw new AppError('User not found', StatusCodes.NOT_FOUND);

  const previousPublicId = user.avatarPublicId;
  const result = await uploadImage(file.buffer, `bera/avatars/${userId}`);
  user.avatar = result.url;
  user.avatarPublicId = result.publicId;
  await user.save();

  if (previousPublicId) {
    try {
      await deleteImage(previousPublicId);
    } catch (err) {
      logger.warn('Failed deleting previous avatar from Cloudinary', { error: err.message, publicId: previousPublicId });
    }
  }
  return User.findById(userId).lean();
}

async function removeAvatar(userId) {
  const user = await User.findById(userId).select('+avatarPublicId');
  if (!user) throw new AppError('User not found', StatusCodes.NOT_FOUND);

  const previousPublicId = user.avatarPublicId;
  user.avatar = null;
  user.avatarPublicId = null;
  await user.save();

  if (previousPublicId) {
    try {
      await deleteImage(previousPublicId);
    } catch (err) {
      logger.warn('Failed deleting removed avatar from Cloudinary', { error: err.message, publicId: previousPublicId });
    }
  }
  return User.findById(userId).lean();
}

async function getAddresses(userId) {
  return Address.find({ user: userId }).lean();
}

async function addAddress(userId, data) {
  if (data.isDefault) {
    await Address.updateMany({ user: userId }, { isDefault: false });
  }
  const address = await Address.create({ ...data, user: userId });
  return address;
}

async function updateAddress(userId, addressId, data) {
  if (data.isDefault) {
    await Address.updateMany({ user: userId, _id: { $ne: addressId } }, { isDefault: false });
  }
  const address = await Address.findOneAndUpdate(
    { _id: addressId, user: userId },
    data,
    { returnDocument: 'after', runValidators: true },
  );
  if (!address) throw new AppError('Address not found', StatusCodes.NOT_FOUND);
  return address;
}

async function deleteAddress(userId, addressId) {
  const address = await Address.findOneAndDelete({ _id: addressId, user: userId });
  if (!address) throw new AppError('Address not found', StatusCodes.NOT_FOUND);
}

async function setDefaultAddress(userId, addressId) {
  await Address.updateMany({ user: userId }, { isDefault: false });
  const address = await Address.findOneAndUpdate(
    { _id: addressId, user: userId },
    { isDefault: true },
    { returnDocument: 'after' },
  );
  if (!address) throw new AppError('Address not found', StatusCodes.NOT_FOUND);
  return address;
}

module.exports = { getProfile, updateProfile, uploadAvatar, removeAvatar, getAddresses, addAddress, updateAddress, deleteAddress, setDefaultAddress };
