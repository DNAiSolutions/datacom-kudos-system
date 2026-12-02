# Kudos System

A "kudos" feature for an internal employee portal. Colleagues can send each other short messages of appreciation, everyone sees them on a shared feed, and administrators can hide or delete inappropriate messages.

Built with **spec-driven development**: the requirements and design in [`SPECIFICATION.md`](SPECIFICATION.md) were written, reviewed, and refined (adding content moderation) before any code was generated.

## Features

- Sign in with email and password (hashed with scrypt, HTTP-only session cookie)
- Pick a colleague from a list and send a message (1 to 500 characters, live counter)
- Public feed of recent kudos with "Load more" pagination
- Admin moderation: hide, unhide, or delete with a required reason, plus a full audit log
- Protection against self-kudos, duplicate submissions, and spam (10 per hour)
- XSS-safe rendering, parameterized SQL, and security headers
- Responsive layout for phone and desktop, with dark mode

## Run it

Requires Node.js 22.5 or newer (uses the built-in `node:sqlite` module).

```bash
npm install
npm start
```

Open http://localhost:3000.

**Demo accounts** (local use only), password `kudos-demo`:

| Email | Role |
|---|---|
| admin@example.com | Admin |
| jordan@example.com | User |
| priya@example.com | User |
| marcus@example.com | User |
| sofia@example.com | User |

## Test it

```bash
npm test
```

13 automated tests cover sign-in, validation, duplicates, rate limiting, pagination, moderation permissions, and the audit log.

## Project structure

```
SPECIFICATION.md   Approved requirements, technical design, and implementation plan
src/
  server.js        Starts the server
  app.js           Express routes, validation, moderation, error handling
  auth.js          Password hashing and sessions
  db.js            SQLite schema and demo seed data
  logger.js        Structured JSON logging
public/            Frontend (HTML, CSS, vanilla JS)
test/              API tests (node --test)
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | Server port |
| `DB_PATH` | `kudos.db` | SQLite file location |
| `NODE_ENV` | none | Set to `production` to mark cookies `Secure` (requires HTTPS) |
