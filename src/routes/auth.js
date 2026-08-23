'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const config = require('../config');
const { pinLimiter } = require('../middleware/rateLimit');
const { asyncHandler } = require('../middleware/error');
const {
  ROLES, signAdminToken, readAdminSession, cookieOptions,
} = require('../middleware/auth');

const router = express.Router();

// Hash the configured PINs once at startup and compare in constant time.
// This keeps plaintext PINs out of comparison logic and satisfies the
// "hash PINs where appropriate" requirement without storing them in the DB.
const ADMIN_PIN_HASH = bcrypt.hashSync(config.adminPin, 10);
const HIDDEN_PIN_HASH = bcrypt.hashSync(config.hiddenAdminPin, 10);

/**
 * POST /api/auth/login
 * Body: { pin }
 * The SAME endpoint accepts either PIN. The role granted is decided purely by
 * which secret matched — the client cannot request a role. The hidden admin is
 * never advertised: an observer only ever sees a generic success/failure.
 */
router.post(
  '/login',
  pinLimiter,
  asyncHandler(async (req, res) => {
    const pin = String(req.body?.pin || '');
    if (!pin || pin.length > 128) {
      return res.status(400).json({ error: 'Invalid PIN.' });
    }

    // Check hidden PIN first (superset role), then normal.
    // Always run both comparisons to avoid trivial timing differences.
    const hiddenMatch = await bcrypt.compare(pin, HIDDEN_PIN_HASH);
    const normalMatch = await bcrypt.compare(pin, ADMIN_PIN_HASH);

    let role = null;
    if (hiddenMatch) role = ROLES.HIDDEN_ADMIN;
    else if (normalMatch) role = ROLES.NORMAL_ADMIN;

    if (!role) {
      return res.status(401).json({ error: 'Incorrect PIN.' });
    }

    const token = signAdminToken(role);
    res.cookie(config.adminCookie, token, cookieOptions(4 * 60 * 60 * 1000));
    // Return the role so the client knows which panel to render, but the URL
    // for the hidden panel is only reachable with a valid HIDDEN_ADMIN cookie.
    return res.json({ ok: true, role });
  })
);

/** GET /api/auth/session — returns current admin role, if any. */
router.get('/session', (req, res) => {
  const session = readAdminSession(req);
  if (!session) return res.json({ authenticated: false });
  return res.json({ authenticated: true, role: session.role });
});

/** POST /api/auth/logout */
router.post('/logout', (req, res) => {
  res.clearCookie(config.adminCookie, { path: '/' });
  res.json({ ok: true });
});

module.exports = router;
