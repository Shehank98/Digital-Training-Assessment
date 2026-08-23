'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config');

const ROLES = {
  NORMAL_ADMIN: 'NORMAL_ADMIN',
  HIDDEN_ADMIN: 'HIDDEN_ADMIN',
};

// A hidden admin implicitly has every normal-admin privilege.
function roleSatisfies(role, required) {
  if (role === ROLES.HIDDEN_ADMIN) return true; // superset of normal admin
  return role === required;
}

function signAdminToken(role) {
  return jwt.sign({ role }, config.sessionSecret, { expiresIn: '4h' });
}

function signExamToken(assessmentId) {
  return jwt.sign({ assessmentId, kind: 'exam' }, config.sessionSecret, { expiresIn: '6h' });
}

function readAdminSession(req) {
  const token = req.cookies?.[config.adminCookie];
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.sessionSecret);
    if (payload.role === ROLES.NORMAL_ADMIN || payload.role === ROLES.HIDDEN_ADMIN) {
      return payload;
    }
    return null;
  } catch {
    return null;
  }
}

function readExamSession(req) {
  const token = req.cookies?.[config.examCookie];
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.sessionSecret);
    if (payload.kind === 'exam' && payload.assessmentId) return payload;
    return null;
  } catch {
    return null;
  }
}

/**
 * Require an admin session with at least `requiredRole`. Because the hidden
 * admin is a superset, a HIDDEN_ADMIN token passes NORMAL_ADMIN checks, but a
 * NORMAL_ADMIN token can never pass a HIDDEN_ADMIN check.
 */
function requireAdmin(requiredRole) {
  return (req, res, next) => {
    const session = readAdminSession(req);
    if (!session) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!roleSatisfies(session.role, requiredRole)) {
      // Do not leak the existence of hidden functionality.
      return res.status(404).json({ error: 'Not found.' });
    }
    req.admin = session;
    next();
  };
}

function requireExam(req, res, next) {
  const session = readExamSession(req);
  if (!session) {
    return res.status(401).json({ error: 'No active assessment session.' });
  }
  req.exam = session;
  next();
}

function cookieOptions(maxAgeMs) {
  return {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    maxAge: maxAgeMs,
    path: '/',
  };
}

module.exports = {
  ROLES,
  roleSatisfies,
  signAdminToken,
  signExamToken,
  readAdminSession,
  readExamSession,
  requireAdmin,
  requireExam,
  cookieOptions,
};
