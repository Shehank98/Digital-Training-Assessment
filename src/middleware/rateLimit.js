'use strict';

const rateLimit = require('express-rate-limit');
const config = require('../config');

// Strict limiter for PIN entry endpoints to slow brute-force attempts.
const pinLimiter = rateLimit({
  windowMs: config.pin.windowMinutes * 60 * 1000,
  max: config.pin.maxAttempts,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again later.' },
  // Count only failed attempts; a successful login should not consume the quota.
  skipSuccessfulRequests: true,
});

// General API limiter to protect against abuse.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' },
});

module.exports = { pinLimiter, apiLimiter };
