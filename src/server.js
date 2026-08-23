'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const config = require('./config');
const { apiLimiter } = require('./middleware/rateLimit');
const { requireAdmin, ROLES, readAdminSession } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/error');

const authRoutes = require('./routes/auth');
const examRoutes = require('./routes/exam');
const adminRoutes = require('./routes/admin');
const hiddenAdminRoutes = require('./routes/hiddenAdmin');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Railway terminates TLS at a proxy

// ── Security headers ─────────────────────────────────────────────────────────
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

app.use(express.json({ limit: '256kb' }));
app.use(cookieParser());

// ── API ──────────────────────────────────────────────────────────────────────
app.use('/api/', apiLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/exam', examRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/hidden-admin', hiddenAdminRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ── Gated hidden-admin assets ────────────────────────────────────────────────
// These files are NOT in the public static directory. They are served only to a
// verified HIDDEN_ADMIN session, so the hidden interface is never discoverable
// or downloadable by normal admins or participants.
const PRIVATE_DIR = path.join(__dirname, '..', 'private');

// Page-level guard: return 404 in EVERY failure case (unauthenticated or wrong
// role) so the very existence of these paths is never revealed.
function hiddenPageGuard(req, res, next) {
  const session = readAdminSession(req);
  if (session?.role === ROLES.HIDDEN_ADMIN) return next();
  return res.status(404).type('text/plain').send('Not found');
}

app.get('/hidden', hiddenPageGuard, (req, res) => {
  res.sendFile(path.join(PRIVATE_DIR, 'hidden-admin.html'));
});
app.get('/hidden/app.js', hiddenPageGuard, (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(PRIVATE_DIR, 'hidden-admin.js'));
});

// ── Static participant + normal-admin assets ─────────────────────────────────
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

// Serve the admin shell. If the visitor already holds a HIDDEN_ADMIN session,
// send them straight to the hidden panel instead of the normal one.
app.get(['/admin', '/admin.html'], (req, res) => {
  const session = readAdminSession(req);
  if (session?.role === ROLES.HIDDEN_ADMIN) {
    return res.redirect('/hidden');
  }
  return res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

// Participant SPA fallback for the root.
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

// ── Errors ───────────────────────────────────────────────────────────────────
app.use(notFoundHandler);
app.use(errorHandler);

const server = app.listen(config.port, () => {
  console.log(`Assessment system listening on port ${config.port} (${config.env})`);
});

// Graceful shutdown
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log(`${sig} received, shutting down.`);
    server.close(() => process.exit(0));
  });
}

module.exports = app;
