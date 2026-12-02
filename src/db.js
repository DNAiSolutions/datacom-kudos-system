const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS kudos (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  from_user_id          INTEGER NOT NULL REFERENCES users(id),
  to_user_id            INTEGER NOT NULL REFERENCES users(id),
  message               TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- Moderation fields (added in spec v2)
  is_visible            INTEGER NOT NULL DEFAULT 1,
  moderated_by          INTEGER REFERENCES users(id),
  moderated_at          TEXT,
  reason_for_moderation TEXT,
  CHECK (from_user_id <> to_user_id)
);

CREATE INDEX IF NOT EXISTS idx_kudos_feed ON kudos (is_visible, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kudos_sender ON kudos (from_user_id, created_at);

-- Audit trail for moderation (added in spec v2)
CREATE TABLE IF NOT EXISTS moderation_log (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  kudos_id         INTEGER NOT NULL,
  admin_id         INTEGER NOT NULL REFERENCES users(id),
  action           TEXT NOT NULL CHECK (action IN ('hide', 'unhide', 'delete')),
  reason           TEXT,
  message_snapshot TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`;

// Demo accounts for local use only. Production should use company single sign-on.
const DEMO_PASSWORD = 'kudos-demo';
const SEED_USERS = [
  { name: 'Alex Admin', email: 'admin@example.com', role: 'admin' },
  { name: 'Jordan Lee', email: 'jordan@example.com', role: 'user' },
  { name: 'Priya Patel', email: 'priya@example.com', role: 'user' },
  { name: 'Marcus Brown', email: 'marcus@example.com', role: 'user' },
  { name: 'Sofia Garcia', email: 'sofia@example.com', role: 'user' },
];

function openDatabase(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);

  const { count } = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  if (count === 0) {
    const insert = db.prepare(
      'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)'
    );
    for (const u of SEED_USERS) insert.run(u.name, u.email, hashPassword(DEMO_PASSWORD), u.role);
  }
  return db;
}

module.exports = { openDatabase, DEMO_PASSWORD };
