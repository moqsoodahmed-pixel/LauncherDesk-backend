const router = require('express').Router()
const jwt = require('jsonwebtoken')
const { OAuth2Client } = require('google-auth-library')
const User = require('../models/User')
const { asyncHandler, AppError } = require('../middleware/errorHandler')
const { register, login, getMe } = require('../controllers/authController')
const { protect } = require('../middleware/auth')
const { registerValidators, loginValidators, validate } = require('../middleware/validate')

const DEFAULT_GOOGLE_CLIENT_ID = '770054467822-jgp4sk217pf9tunkifigfvj3ermu7fr4.apps.googleusercontent.com'

// ── POST /api/auth/google-token ──────────────────────────────────────────────
// Frontend sends the Google ID token or access token → we verify it → create/find user → return our JWT
router.post('/google-token', asyncHandler(async (req, res, next) => {
    const { token, accessToken } = req.body
    if (!token && !accessToken) return next(new AppError('Google token is required', 400))

    const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID

    let email, name, googleId, picture

    if (accessToken) {
        // Verify and get user profile directly from Google API using access token
        try {
            const [googleRes, infoRes] = await Promise.all([
                fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                    headers: { Authorization: `Bearer ${accessToken}` },
                }),
                fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`).catch(() => null),
            ])
            if (!googleRes.ok) {
                return next(new AppError('Invalid or expired Google access token', 401))
            }
            if (infoRes && infoRes.ok) {
                const info = await infoRes.json().catch(() => null)
                const tokenAud = info?.aud || info?.azp
                if (tokenAud && tokenAud !== GOOGLE_CLIENT_ID) {
                    return next(new AppError('Google token client mismatch', 401))
                }
            }
            const profile = await googleRes.json()
            email = profile.email
            name = profile.name
            googleId = profile.sub
            picture = profile.picture
        } catch {
            return next(new AppError('Failed to verify Google access token', 401))
        }
    } else {
        // Verify the ID token with Google
        const client = new OAuth2Client(GOOGLE_CLIENT_ID)
        try {
            const ticket = await client.verifyIdToken({
                idToken: token,
                audience: GOOGLE_CLIENT_ID,
            })
            const payload = ticket.getPayload()
            email = payload.email
            name = payload.name
            googleId = payload.sub
            picture = payload.picture
        } catch {
            return next(new AppError('Invalid Google token', 401))
        }
    }

    if (!email) return next(new AppError('Google account has no email', 400))

    const normalizedEmail = String(email).toLowerCase().trim()
    const { isSuperAdminEmail, syncOwnerSuperAdminRecords } = require('../config/superAdmin')
    const isOwner = isSuperAdminEmail(normalizedEmail)

    // Find existing user or create new one
    let user = await User.findOne({ email: normalizedEmail })
    if (!user) {
        user = await User.create({
            name: name || normalizedEmail.split('@')[0],
            email: normalizedEmail,
            password: googleId + process.env.JWT_SECRET,   // unusable password — OAuth users can't email-login
            googleId,
            avatar: picture,
            role: isOwner ? 'admin' : 'user',
            isActive: true,
            authProvider: 'google',
            emailVerified: true,
            emailVerifiedAt: new Date(),
        })
    } else {
        if (!user.googleId) {
            user.googleId = googleId
            user.authProvider = user.authProvider || 'local'
            if (picture && !user.avatar) user.avatar = picture
            await user.save()
        }
        if (isOwner) {
            await syncOwnerSuperAdminRecords({ ldUser: user })
        }
    }

    if (!user.isActive) return next(new AppError('Account is deactivated. Contact support.', 403))

    const { isPortalRole, issuePortalSession } = require('../services/portal/portalSession.service')
    if (isOwner || isPortalRole(user.role)) {
        const portalSession = await issuePortalSession({ user, req, res })
        return res.json(portalSession)
    }

    const authToken = jwt.sign({ id: user._id }, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRE || '7d',
    })

    res.json({
        success: true,
        token: authToken,
        user: {
            _id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            avatar: user.avatar,
        },
    })
}))

// ── POST /api/auth/microsoft-token ───────────────────────────────────────────
// Frontend sends the Microsoft ID token → we decode it → create/find user → return our JWT
router.post('/microsoft-token', asyncHandler(async (req, res, next) => {
    const { token } = req.body
    if (!token) return next(new AppError('Microsoft token is required', 400))

    // Microsoft ID tokens are standard JWTs — decode without verifying signature
    // (MSAL already verified it on the client side)
    let payload
    try {
        payload = jwt.decode(token)
        if (!payload) throw new Error('Empty payload')
    } catch {
        return next(new AppError('Invalid Microsoft token', 401))
    }

    if (process.env.MICROSOFT_CLIENT_ID && payload.aud && payload.aud !== process.env.MICROSOFT_CLIENT_ID) {
        return next(new AppError('Microsoft token audience mismatch', 401))
    }

    const email = payload.email || payload.preferred_username || payload.upn
    const name = payload.name || payload.displayName
    const microsoftId = payload.oid || payload.sub

    if (!email) return next(new AppError('Microsoft account has no email address', 400))

    const normalizedEmail = String(email).toLowerCase().trim()
    const { isSuperAdminEmail, syncOwnerSuperAdminRecords } = require('../config/superAdmin')
    const isOwner = isSuperAdminEmail(normalizedEmail)

    let user = await User.findOne({ email: normalizedEmail })
    if (!user) {
        user = await User.create({
            name: name || normalizedEmail.split('@')[0],
            email: normalizedEmail,
            password: microsoftId + process.env.JWT_SECRET,
            microsoftId,
            role: isOwner ? 'admin' : 'user',
            isActive: true,
            authProvider: 'microsoft',
            emailVerified: true,
            emailVerifiedAt: new Date(),
        })
    } else {
        if (!user.microsoftId) {
            user.microsoftId = microsoftId
            user.authProvider = user.authProvider || 'local'
            await user.save()
        }
        if (isOwner) {
            await syncOwnerSuperAdminRecords({ ldUser: user })
        }
    }

    if (!user.isActive) return next(new AppError('Account is deactivated. Contact support.', 403))

    const { isPortalRole, issuePortalSession } = require('../services/portal/portalSession.service')
    if (isOwner || isPortalRole(user.role)) {
        const portalSession = await issuePortalSession({ user, req, res })
        return res.json(portalSession)
    }

    const authToken = jwt.sign({ id: user._id }, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRE || '7d',
    })

    res.json({
        success: true,
        token: authToken,
        user: {
            _id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
            avatar: user.avatar,
        },
    })
}))

router.post('/register', registerValidators, validate, register)

// ── Email OTP verification ────────────────────────────────────────────
// POST /api/auth/otp/send    (logged in) — send / resend the verification code
// POST /api/auth/otp/verify  (logged in) — body { otp }
const otpService = require('../services/otpService')
router.post('/otp/send', protect, asyncHandler(async (req, res, next) => {
    try {
        const r = await otpService.sendOtp(req.user)
        res.json({ success: true, message: 'Verification code sent to your email.', ...r })
    } catch (e) { next(new AppError(e.message, e.statusCode || 400)) }
}))
router.post('/otp/verify', protect, asyncHandler(async (req, res, next) => {
    try {
        const r = await otpService.verifyOtp(req.user, req.body.otp)
        res.json({ success: true, message: r.alreadyVerified ? 'Email already verified.' : 'Email verified successfully.', emailVerified: true })
    } catch (e) { next(new AppError(e.message, e.statusCode || 400)) }
}))
router.post('/login', loginValidators, validate, login)
router.get('/me', protect, getMe)
const crypto = require('crypto')

// ── POST /api/auth/forgot-password ───────────────────────────────────────────
// User submits email → we generate a reset token → send email with reset link
router.post('/forgot-password', asyncHandler(async (req, res, next) => {
    const { email } = req.body
    if (!email) return next(new AppError('Email address is required', 400))

    // Portal accounts (portal_users) are reset by the Portal's own service, which emails a
    // link to /reset-password (the original Portal reset page, routed in the frontend).
    const { User: PortalUser } = require('../models/portal')
    if (await PortalUser.exists({ email: email.toLowerCase().trim() })) {
        await require('../services/portal/auth.service').requestPasswordReset({
            email: email.toLowerCase().trim(), ipAddress: req.ip, userAgent: req.headers['user-agent'],
        })
        return res.json({ success: true, message: 'If an account exists with that email, a reset link has been sent.' })
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() })

    // Always return success even if user not found (security — don't reveal emails)
    if (!user) {
        return res.json({
            success: true,
            message: 'If an account exists with that email, a reset link has been sent.'
        })
    }

    // Generate a secure random token
    const resetToken = crypto.randomBytes(32).toString('hex')
    const hashedToken = crypto.createHash('sha256').update(resetToken).digest('hex')

    // Save hashed token + expiry (15 minutes) to user
    user.passwordResetToken = hashedToken
    user.passwordResetExpires = Date.now() + 15 * 60 * 1000  // 15 min
    await user.save()

    // Build reset URL (frontend handles the form)
    const resetURL = `${process.env.CLIENT_URL}/user/reset-password?token=${resetToken}&email=${encodeURIComponent(email)}`

    // Send email via Brevo
    const { sendEmail } = require('../config/email')
    try {
        await sendEmail({
            to: email,
            subject: 'Reset your LauncherDesk password',
            html: `
        <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:32px 24px;background:#ffffff">
          <div style="text-align:center;margin-bottom:28px">
            <img src="https://launcherdesk.com/logo.png" alt="LauncherDesk" style="height:36px" onerror="this.style.display='none'"/>
          </div>
          <h2 style="color:#0A2540;font-size:22px;margin-bottom:8px">Reset your password</h2>
          <p style="color:#475569;font-size:15px;line-height:1.6;margin-bottom:24px">
            We received a request to reset the password for your LauncherDesk account associated with <strong>${email}</strong>.
          </p>
          <div style="text-align:center;margin-bottom:28px">
            <a href="${resetURL}" style="display:inline-block;background:linear-gradient(135deg,#1D6FE0,#0F52C0);color:#ffffff;text-decoration:none;padding:14px 32px;border-radius:10px;font-size:15px;font-weight:700">
              Reset Password →
            </a>
          </div>
          <p style="color:#94A3B8;font-size:13px;line-height:1.6">
            This link expires in <strong>15 minutes</strong>. If you didn't request a password reset, you can safely ignore this email — your password will not change.
          </p>
          <hr style="border:none;border-top:1px solid #E2E8F0;margin:24px 0"/>
          <p style="color:#94A3B8;font-size:12px;text-align:center">
            LauncherDesk — Startups Made Easy<br/>
            472/7, 20th L Cross Rd, Koramangala, Bengaluru 560095
          </p>
        </div>
      `
        })
    } catch (err) {
        // If email fails, clear the token so user can try again
        user.passwordResetToken = undefined
        user.passwordResetExpires = undefined
        await user.save()
        return next(new AppError('Failed to send reset email. Please try again.', 500))
    }

    res.json({
        success: true,
        message: 'If an account exists with that email, a reset link has been sent.'
    })
}))

// ── POST /api/auth/reset-password ────────────────────────────────────────────
// User submits new password with the token from the email link
router.post('/reset-password', asyncHandler(async (req, res, next) => {
    const { token, email, password } = req.body

    if (!token || !email || !password) {
        return next(new AppError('Token, email and new password are required', 400))
    }
    if (password.length < 6) {
        return next(new AppError('Password must be at least 6 characters', 400))
    }

    // Hash the token from the URL to compare with stored hash
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex')

    const user = await User.findOne({
        email: email.toLowerCase().trim(),
        passwordResetToken: hashedToken,
        passwordResetExpires: { $gt: Date.now() },  // not expired
    })

    if (!user) {
        return next(new AppError('Reset link is invalid or has expired. Please request a new one.', 400))
    }

    // Update password — the User model pre-save hook will hash it
    user.password = password
    user.passwordResetToken = undefined
    user.passwordResetExpires = undefined
    await user.save()

    // Auto-login: return Portal session if portal role, else legacy JWT
    const { isPortalRole, issuePortalSession } = require('../services/portal/portalSession.service')
    if (isPortalRole(user.role)) {
        const portalSession = await issuePortalSession({ user, rawPassword: password, req, res })
        return res.json({
            ...portalSession,
            message: 'Password reset successfully. You are now logged in.',
        })
    }

    const authToken = jwt.sign({ id: user._id }, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRE || '7d',
    })

    res.json({
        success: true,
        message: 'Password reset successfully. You are now logged in.',
        token: authToken,
        user: {
            _id: user._id,
            name: user.name,
            email: user.email,
            role: user.role,
        },
    })
}))
module.exports = router