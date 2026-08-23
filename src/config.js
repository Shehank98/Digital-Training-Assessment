'use strict';

require('dotenv').config();

function required(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const isProduction = process.env.NODE_ENV === 'production';

const config = {
  env: process.env.NODE_ENV || 'development',
  isProduction,
  port: parseInt(process.env.PORT || '3000', 10),

  databaseUrl: required('DATABASE_URL'),
  databaseSsl: (process.env.DATABASE_SSL || (isProduction ? 'true' : 'false')) === 'true',

  adminPin: required('ADMIN_PIN'),
  hiddenAdminPin: required('HIDDEN_ADMIN_PIN'),

  sessionSecret: required('SESSION_SECRET', isProduction ? undefined : 'dev-insecure-secret'),

  cookieSecure: (process.env.COOKIE_SECURE || (isProduction ? 'true' : 'false')) === 'true',

  pin: {
    maxAttempts: parseInt(process.env.PIN_MAX_ATTEMPTS || '5', 10),
    windowMinutes: parseInt(process.env.PIN_WINDOW_MINUTES || '15', 10),
  },

  // Cookie names
  adminCookie: 'admin_session',
  examCookie: 'exam_session',
};

// Guard: hidden PIN and normal PIN must differ, otherwise the separation is meaningless.
if (config.adminPin === config.hiddenAdminPin) {
  throw new Error('ADMIN_PIN and HIDDEN_ADMIN_PIN must be different values.');
}

module.exports = config;
