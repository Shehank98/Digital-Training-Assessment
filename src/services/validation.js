'use strict';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && EMAIL_RE.test(email.trim());
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** Trim and cap a string; returns null for empty. */
function cleanString(value, maxLen = 5000) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (s.length === 0) return null;
  return s.slice(0, maxLen);
}

function isBool(v) {
  return typeof v === 'boolean';
}

module.exports = { isValidEmail, normalizeEmail, cleanString, isBool };
