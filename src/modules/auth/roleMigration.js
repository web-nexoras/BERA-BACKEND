'use strict';

const User = require('./auth.model');

async function migrateLegacyUserRoles() {
  const collection = User.collection;
  const ownerMigration = await collection.updateMany(
    { role: 'owner' },
    { $set: { role: 'admin', adminPermissions: { canAccessAdvancedAdmin: true, canManagePaymentSettings: true, canPermanentlyDeleteOrders: true } } },
  );
  const staffMigration = await collection.updateMany(
    { role: 'staff' },
    { $set: { role: 'admin', adminPermissions: { canAccessAdvancedAdmin: false, canManagePaymentSettings: false, canPermanentlyDeleteOrders: false } } },
  );
  return (ownerMigration.modifiedCount || 0) + (staffMigration.modifiedCount || 0);
}

module.exports = { migrateLegacyUserRoles };
