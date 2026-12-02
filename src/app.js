const path = require('node:path');
const express = require('express');
const { verifyPassword, SessionStore, parseCookies } = require('./auth');
const log = require('./logger');

const MAX_MESSAGE = 500;
const RATE_LIMIT_PER_HOUR = 10;
const DUPLICATE_WINDOW_HOURS = 24;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Trim, remove control characters (keep normal line breaks), enforce length.
function cleanMessage(raw) {
  if (typeof raw !== 'string') throw new HttpError(400, 'Message is required.');
  const msg = raw.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim();
  if (!msg) throw new HttpError(400, 'Message cannot be empty.');
  if (msg.length > MAX_MESSAGE) throw new HttpError(400, `Message must be ${MAX_MESSAGE} characters or fewer.`);
  return msg;
}

function cleanReason(raw) {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason) throw new HttpError(400, 'A reason is required for this moderation action.');
  if (reason.length > 300) throw new HttpError(400, 'Reason must be 300 characters or fewer.');
  return reason;
}

function parseLimit(value, fallback, max) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

function createApp(db) {
  const app = express();
  const sessions = new SessionStore();
  const secureCookie = process.env.NODE_ENV === 'production';

  const q = {
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ? AND is_active = 1'),
    userById: db.prepare('SELECT id, name, email, role FROM users WHERE id = ? AND is_active = 1'),
    colleagues: db.prepare('SELECT id, name FROM users WHERE is_active = 1 AND id <> ? ORDER BY name'),
    countRecent: db.prepare('SELECT COUNT(*) AS n FROM kudos WHERE from_user_id = ? AND created_at > ?'),
    findDuplicate: db.prepare(
      'SELECT id FROM kudos WHERE from_user_id = ? AND to_user_id = ? AND message = ? AND created_at > ?'
    ),
    insertKudos: db.prepare('INSERT INTO kudos (from_user_id, to_user_id, message) VALUES (?, ?, ?)'),
    kudosById: db.prepare('SELECT * FROM kudos WHERE id = ?'),
    setVisibility: db.prepare(
      `UPDATE kudos SET is_visible = ?, moderated_by = ?, moderated_at = ?, reason_for_moderation = ?
       WHERE id = ?`
    ),
    deleteKudos: db.prepare('DELETE FROM kudos WHERE id = ?'),
    logModeration: db.prepare(
      'INSERT INTO moderation_log (kudos_id, admin_id, action, reason, message_snapshot) VALUES (?, ?, ?, ?, ?)'
    ),
  };

  const FEED_SELECT = `
    SELECT k.id, k.message, k.created_at, k.is_visible, k.moderated_at, k.reason_for_moderation,
           f.id AS from_id, f.name AS from_name, t.id AS to_id, t.name AS to_name, m.name AS moderated_by_name
    FROM kudos k
    JOIN users f ON f.id = k.from_user_id
    JOIN users t ON t.id = k.to_user_id
    LEFT JOIN users m ON m.id = k.moderated_by`;

  function toKudos(row) {
    return {
      id: row.id,
      message: row.message,
      createdAt: row.created_at,
      from: { id: row.from_id, name: row.from_name },
      to: { id: row.to_id, name: row.to_name },
      isVisible: row.is_visible === 1,
      moderation: row.moderated_at
        ? { by: row.moderated_by_name, at: row.moderated_at, reason: row.reason_for_moderation }
        : null,
    };
  }

  function listKudos({ visibleOnly, limit, before }) {
    const where = [];
    const params = [];
    if (visibleOnly) where.push('k.is_visible = 1');
    if (before) {
      where.push('k.id < ?');
      params.push(before);
    }
    const sql = `${FEED_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY k.id DESC LIMIT ?`;
    const rows = db.prepare(sql).all(...params, limit + 1);
    const items = rows.slice(0, limit).map(toKudos);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
  }

  // ---------- Middleware ----------
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:",
    });
    next();
  });
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

  app.use((req, res, next) => {
    const token = parseCookies(req.headers.cookie).session;
    const session = sessions.get(token);
    req.sessionToken = token;
    req.user = session ? q.userById.get(session.userId) || null : null;
    next();
  });

  const requireUser = (req, res, next) =>
    req.user ? next() : next(new HttpError(401, 'Please sign in.'));
  const requireAdmin = (req, res, next) => {
    if (!req.user) return next(new HttpError(401, 'Please sign in.'));
    if (req.user.role !== 'admin') return next(new HttpError(403, 'Admins only.'));
    next();
  };

  // ---------- Auth ----------
  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      throw new HttpError(400, 'Email and password are required.');
    }
    const user = q.userByEmail.get(email.trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) {
      log.warn('login_failed', { email: email.trim().toLowerCase() });
      throw new HttpError(401, 'Incorrect email or password.');
    }
    const token = sessions.create(user.id);
    res.cookie('session', token, { httpOnly: true, sameSite: 'strict', secure: secureCookie, path: '/' });
    log.info('login', { userId: user.id });
    res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  });

  app.post('/api/auth/logout', requireUser, (req, res) => {
    sessions.destroy(req.sessionToken);
    res.clearCookie('session', { path: '/' });
    res.status(204).end();
  });

  app.get('/api/me', requireUser, (req, res) => res.json({ user: req.user }));

  // ---------- Colleagues ----------
  app.get('/api/users', requireUser, (req, res) => res.json(q.colleagues.all(req.user.id)));

  // ---------- Kudos ----------
  app.get('/api/kudos', requireUser, (req, res) => {
    const limit = parseLimit(req.query.limit, 20, 50);
    const before = parseLimit(req.query.before, null, Number.MAX_SAFE_INTEGER);
    res.json(listKudos({ visibleOnly: true, limit, before }));
  });

  app.post('/api/kudos', requireUser, (req, res) => {
    const { toUserId, message } = req.body || {};
    const recipientId = Number(toUserId);
    if (!Number.isInteger(recipientId)) throw new HttpError(400, 'Please choose a colleague.');
    if (recipientId === req.user.id) throw new HttpError(400, 'You cannot give kudos to yourself.');
    if (!q.userById.get(recipientId)) throw new HttpError(400, 'That colleague could not be found.');
    const clean = cleanMessage(message);

    const now = Date.now();
    const hourAgo = new Date(now - 60 * 60 * 1000).toISOString();
    if (q.countRecent.get(req.user.id, hourAgo).n >= RATE_LIMIT_PER_HOUR) {
      log.warn('rate_limited', { userId: req.user.id });
      throw new HttpError(429, `You can send up to ${RATE_LIMIT_PER_HOUR} kudos per hour. Please try again later.`);
    }
    const dupSince = new Date(now - DUPLICATE_WINDOW_HOURS * 60 * 60 * 1000).toISOString();
    if (q.findDuplicate.get(req.user.id, recipientId, clean, dupSince)) {
      throw new HttpError(409, 'You already sent this kudos. Duplicate submissions are blocked.');
    }

    const { lastInsertRowid } = q.insertKudos.run(req.user.id, recipientId, clean);
    const row = db.prepare(`${FEED_SELECT} WHERE k.id = ?`).get(lastInsertRowid);
    log.info('kudos_created', { kudosId: Number(lastInsertRowid), from: req.user.id, to: recipientId });
    res.status(201).json({ kudos: toKudos(row) });
  });

  // ---------- Moderation (admin) ----------
  app.get('/api/admin/kudos', requireAdmin, (req, res) => {
    const limit = parseLimit(req.query.limit, 50, 100);
    const before = parseLimit(req.query.before, null, Number.MAX_SAFE_INTEGER);
    res.json(listKudos({ visibleOnly: false, limit, before }));
  });

  app.patch('/api/admin/kudos/:id', requireAdmin, (req, res) => {
    const kudos = q.kudosById.get(Number(req.params.id));
    if (!kudos) throw new HttpError(404, 'Kudos not found.');
    const { isVisible } = req.body || {};
    if (typeof isVisible !== 'boolean') throw new HttpError(400, 'isVisible must be true or false.');

    const action = isVisible ? 'unhide' : 'hide';
    const reason = isVisible ? (req.body.reason || '').toString().trim() || null : cleanReason(req.body.reason);
    q.setVisibility.run(isVisible ? 1 : 0, req.user.id, new Date().toISOString(), reason, kudos.id);
    q.logModeration.run(kudos.id, req.user.id, action, reason, kudos.message);
    log.info('kudos_moderated', { kudosId: kudos.id, adminId: req.user.id, action });

    res.json({ kudos: toKudos(db.prepare(`${FEED_SELECT} WHERE k.id = ?`).get(kudos.id)) });
  });

  app.delete('/api/admin/kudos/:id', requireAdmin, (req, res) => {
    const kudos = q.kudosById.get(Number(req.params.id));
    if (!kudos) throw new HttpError(404, 'Kudos not found.');
    const reason = cleanReason((req.body || {}).reason);
    q.logModeration.run(kudos.id, req.user.id, 'delete', reason, kudos.message);
    q.deleteKudos.run(kudos.id);
    log.info('kudos_moderated', { kudosId: kudos.id, adminId: req.user.id, action: 'delete' });
    res.status(204).end();
  });

  // ---------- Errors ----------
  app.use('/api', (req, res, next) => next(new HttpError(404, 'Not found.')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') err = new HttpError(400, 'Invalid JSON.');
    const status = err.status || 500;
    if (status >= 500) log.error('server_error', { path: req.path, message: err.message });
    res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again.' : err.message });
  });

  return app;
}

module.exports = { createApp, cleanMessage, MAX_MESSAGE, RATE_LIMIT_PER_HOUR };
