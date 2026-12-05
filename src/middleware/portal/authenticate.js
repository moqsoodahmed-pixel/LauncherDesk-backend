const jwt = require('jsonwebtoken');
const { verifyAccessToken } = require('../../services/portal/token.service');
const { User } = require('../../models/portal');
const AppError = require('../../utils/portal/AppError');
const { isSuperAdminEmail, syncOwnerSuperAdminRecords } = require('../../config/superAdmin');
const { generateAdminCode } = require('../../services/portal/idGenerator.service');
const { USER_STATUS } = require('../../constants/portal/userStatus');

/**
 * Verifies the JWT access token on the Authorization header, loads the
 * current user from the database (so status/role/permission changes take
 * effect immediately rather than waiting for token expiry), and attaches
 * it as req.user. Supports both Portal JWT tokens and unified LauncherDesk tokens.
 */
async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');

    if (scheme !== 'Bearer' || !token) {
      throw AppError.unauthenticated('Missing or malformed Authorization header.');
    }

    let decoded;
    let isLegacy = false;
    try {
      decoded = verifyAccessToken(token);
    } catch (err) {
      if (err.name === 'TokenExpiredError') throw AppError.tokenExpired();
      if (process.env.JWT_SECRET) {
        try {
          decoded = jwt.verify(token, process.env.JWT_SECRET);
          isLegacy = true;
        } catch (legacyErr) {
          if (legacyErr.name === 'TokenExpiredError') throw AppError.tokenExpired();
          throw AppError.tokenInvalid();
        }
      } else {
        throw AppError.tokenInvalid();
      }
    }

    const userId = decoded.sub || decoded.id;
    if (!userId) {
      throw AppError.tokenInvalid();
    }

    let user = await User.findById(userId);
    if (!user) {
      // If user wasn't found in PortalUser, check if userId belongs to a LauncherDesk User
      try {
        const { User: LdUser } = require('../../models/User');
        const ldUser = await LdUser.findById(userId).catch(() => null);
        if (ldUser && ldUser.email) {
          user = await User.findOne({ email: String(ldUser.email).toLowerCase().trim() });
          if (!user) {
            const { issuePortalSession } = require('../../services/portal/portalSession.service');
            await issuePortalSession({ user: ldUser, req, res });
            user = await User.findOne({ email: String(ldUser.email).toLowerCase().trim() });
          }
        }
      } catch {}
    }

    if (!user) {
      throw AppError.unauthenticated('User no longer exists.');
    }
    if (user.status !== USER_STATUS.ACTIVE) {
      throw AppError.accountDisabled();
    }
    if (isSuperAdminEmail(user.email)) {
      await syncOwnerSuperAdminRecords({ portalUser: user, generateAdminCode });
    } else if (process.env.NODE_ENV === 'production' && user.role !== 'CLIENT') {
      user.role = 'CLIENT';
      user.permissions = undefined;
      await user.save();
    }
    // Logout-all / password change / disable bump tokenVersion, killing
    // access tokens issued before the event. Only check tv for non-legacy tokens.
    if (!isLegacy && (decoded.tv ?? 0) !== (user.tokenVersion ?? 0)) {
      throw AppError.tokenInvalid('Session is no longer valid.');
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = authenticate;
