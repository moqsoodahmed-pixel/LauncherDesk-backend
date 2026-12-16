'use strict';

const { ALL_PERMISSIONS } = require('../constants/portal/permissions');
const { ROLES } = require('../constants/portal/roles');
const { USER_STATUS } = require('../constants/portal/userStatus');

const OWNER_SUPER_ADMIN_EMAIL = 'moqsood.ahmed@gmail.com';
const OWNER_SUPER_ADMIN_EMAILS = [
  'moqsood.ahmed@gmail.com',
  'moqsood@launcherdesk.com',
];

function normalizeEmail(email) {
  return String(email || '').toLowerCase().trim();
}

function getSuperAdminEmails() {
  const configured = (process.env.SUPER_ADMIN_EMAILS || '')
    .split(',')
    .map(normalizeEmail)
    .filter(Boolean);
  return [...new Set([...OWNER_SUPER_ADMIN_EMAILS, ...configured])];
}

function isSuperAdminEmail(email) {
  const normalized = normalizeEmail(email);
  return !!normalized && getSuperAdminEmails().includes(normalized);
}

/**
 * Ensures the sole owner account (moqsood.ahmed@gmail.com) is always active
 * SUPER_ADMIN in PortalUser and 'admin' in legacy User.
 */
async function syncOwnerSuperAdminRecords({ portalUser = null, ldUser = null, generateAdminCode = null } = {}) {
  const email = normalizeEmail(portalUser?.email || ldUser?.email);
  if (!isSuperAdminEmail(email)) return { portalUser, ldUser };

  if (portalUser) {
    let dirty = false;
    if (portalUser.role !== ROLES.SUPER_ADMIN) {
      portalUser.role = ROLES.SUPER_ADMIN;
      dirty = true;
    }
    if (!Array.isArray(portalUser.permissions) || portalUser.permissions.length !== ALL_PERMISSIONS.length) {
      portalUser.permissions = [...ALL_PERMISSIONS];
      dirty = true;
    }
    if (portalUser.status !== USER_STATUS.ACTIVE) {
      portalUser.status = USER_STATUS.ACTIVE;
      dirty = true;
    }
    if (portalUser.clientProfile) {
      portalUser.clientProfile = undefined;
      dirty = true;
    }
    if (!portalUser.adminCode && typeof generateAdminCode === 'function') {
      portalUser.adminCode = await generateAdminCode();
      dirty = true;
    }
    if (dirty && typeof portalUser.save === 'function') {
      await portalUser.save();
    }
  }

  if (ldUser) {
    let dirty = false;
    if (ldUser.role !== 'admin') {
      ldUser.role = 'admin';
      dirty = true;
    }
    if (!ldUser.isActive) {
      ldUser.isActive = true;
      dirty = true;
    }
    if (!ldUser.emailVerified) {
      ldUser.emailVerified = true;
      dirty = true;
    }
    if (dirty && typeof ldUser.save === 'function') {
      await ldUser.save();
    }
  }

  return { portalUser, ldUser };
}

module.exports = {
  OWNER_SUPER_ADMIN_EMAIL,
  OWNER_SUPER_ADMIN_EMAILS,
  normalizeEmail,
  getSuperAdminEmails,
  isSuperAdminEmail,
  syncOwnerSuperAdminRecords,
};
