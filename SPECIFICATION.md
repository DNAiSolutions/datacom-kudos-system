# Kudos System Specification

**Project:** Kudos feature for the Datacom internal employee portal
**Architect:** Daysha Blount
**Status:** Approved for implementation (v2, after architect review)

## Revision History

| Version | Change | By |
|---|---|---|
| v1 | AI-generated draft from the initial prompt | AI agent |
| v2 | Added content moderation (user story 6, admin acceptance criteria, moderation fields on `kudos`, `moderation_log` table, admin endpoints). Added edge cases: duplicate submissions, spam rate limiting, self-kudos, deleted or inactive recipients. Added pagination to the feed. | Daysha Blount (architect review) |

**Initial prompt:**
> Create a feature for our internal web app that allows users to give 'kudos' to their colleagues. A user should be able to select another user from a list, write a short message of appreciation, and submit it. There should also be a public feed on the main dashboard where all recently submitted kudos are visible.

---

## 1. Functional Requirements

### 1.1 User Stories

1. As a user, I can sign in so that kudos are tied to my real identity.
2. As a user, I can select another colleague from a dropdown list.
3. As a user, I can write a message of appreciation (1 to 500 characters).
4. As a user, I can submit the kudos, and it is stored in the database.
5. As a user, I can view a feed of recent kudos on the dashboard, newest first.
6. **As an administrator, I can hide, unhide, or delete inappropriate kudos messages, and give a reason, so the feed stays professional.** *(added in v2)*
7. **As an administrator, I can see a moderation view that includes hidden kudos and who moderated them.** *(added in v2)*

### 1.2 Acceptance Criteria

**Story 1: Authentication**
- Users sign in with email and password. Passwords are stored as salted hashes, never plain text.
- A signed-in session is kept in an HTTP-only cookie. Signing out ends the session.
- Every kudos API call requires a signed-in user (401 if not).

**Story 2: Colleague selection**
- The dropdown lists all active users except the signed-in user, sorted by name.
- Inactive (deactivated) users do not appear.

**Story 3: Message**
- The message is trimmed. Empty messages are rejected.
- The maximum is 500 characters. The form shows a live character counter.
- Control characters are removed before saving.

**Story 4: Submit**
- A successful submit returns 201 and the new kudos appears at the top of the feed without a page reload.
- Validation errors return 400 with a clear message shown next to the form.

**Story 5: Feed**
- Shows giver, recipient, message, and time submitted.
- Shows only visible kudos (`is_visible = true`).
- Loads 20 at a time with a "Load more" button (pagination).
- Messages are displayed as plain text so HTML or scripts in a message never run.

**Story 6: Moderation (v2)**
- Only users with the `admin` role can hide, unhide, or delete (403 for everyone else).
- Hiding requires a reason. Hidden kudos disappear from the public feed immediately but stay in the database.
- Delete permanently removes the kudos. The action is still recorded in `moderation_log`.
- Every moderation action records who did it, when, and why.

**Story 7: Moderation view (v2)**
- Admins see an extra "Moderation" panel listing all kudos, including hidden ones, with their status and reason.

### 1.3 Edge Cases (added in v2)

| Case | Rule | Response |
|---|---|---|
| Self-kudos | A user cannot give kudos to themselves | 400 |
| Recipient does not exist or is inactive | Rejected | 400 |
| Duplicate submission (same giver, recipient, and message within 24 hours, such as a double click) | Rejected | 409 |
| Spam | Max 10 kudos per user per rolling hour | 429 |
| Inappropriate content | Admin hides or deletes it (story 6) | n/a |
| Moderating a kudos that no longer exists | Rejected | 404 |

### 1.4 Non-Functional Requirements

- Responsive layout that works on phones (360px wide) up to desktop.
- Clear error messages for every failed action.
- Structured logs for sign-ins, submissions, moderation actions, and errors.

---

## 2. Technical Design

### 2.1 Stack

- **Backend:** Node.js 22.5+ with Express
- **Database:** SQLite through Node's built-in `node:sqlite` module (easy to swap for PostgreSQL in production)
- **Frontend:** HTML, CSS, and vanilla JavaScript served by Express
- **Tests:** Node's built-in test runner (`node --test`)

### 2.2 Database Schema

**users**

| Field | Type | Notes |
|---|---|---|
| id | INTEGER | Primary key |
| name | TEXT | Required |
| email | TEXT | Required, unique |
| password_hash | TEXT | scrypt hash, `salt:hash` |
| role | TEXT | `user` or `admin`, default `user` |
| is_active | INTEGER (boolean) | Default 1 |
| created_at | TEXT | ISO timestamp |

**kudos**

| Field | Type | Notes |
|---|---|---|
| id | INTEGER | Primary key |
| from_user_id | INTEGER | FK to users.id |
| to_user_id | INTEGER | FK to users.id, CHECK not equal to from_user_id |
| message | TEXT | 1 to 500 characters |
| created_at | TEXT | ISO timestamp, indexed for the feed |
| **is_visible** | INTEGER (boolean) | **Default 1 (true). Added in v2.** |
| **moderated_by** | INTEGER | **FK to users.id, null until moderated. Added in v2.** |
| **moderated_at** | TEXT | **Null until moderated. Added in v2.** |
| **reason_for_moderation** | TEXT | **Null until moderated. Added in v2.** |

Index: `(is_visible, created_at DESC)` so the public feed query stays fast as the table grows.

**moderation_log** *(added in v2)*

| Field | Type | Notes |
|---|---|---|
| id | INTEGER | Primary key |
| kudos_id | INTEGER | The kudos acted on (kept even after a delete) |
| admin_id | INTEGER | FK to users.id |
| action | TEXT | `hide`, `unhide`, or `delete` |
| reason | TEXT | Required for hide and delete |
| message_snapshot | TEXT | Copy of the message, so deletes stay auditable |
| created_at | TEXT | ISO timestamp |

**Relationships:** a user gives many kudos and receives many kudos. An admin can moderate many kudos. Each kudos can have many moderation log entries.

### 2.3 API Endpoints

All responses are JSON. Errors use `{ "error": "message" }`.

| Method | Path | Auth | Body / Query | Success | Errors |
|---|---|---|---|---|---|
| POST | `/api/auth/login` | none | `{ email, password }` | 200 `{ user }` | 400, 401 |
| POST | `/api/auth/logout` | user | none | 204 | none |
| GET | `/api/me` | user | none | 200 `{ user }` | 401 |
| GET | `/api/users` | user | none | 200 `[{ id, name }]` (active, not me) | 401 |
| GET | `/api/kudos` | user | `?limit=20&before=<id>` | 200 `{ items, nextCursor }` (visible only) | 401 |
| POST | `/api/kudos` | user | `{ toUserId, message }` | 201 `{ kudos }` | 400, 401, 409, 429 |
| GET | `/api/admin/kudos` | admin | `?limit=50&before=<id>` | 200 `{ items, nextCursor }` (all) | 401, 403 |
| PATCH | `/api/admin/kudos/:id` | admin | `{ isVisible, reason }` | 200 `{ kudos }` | 400, 401, 403, 404 |
| DELETE | `/api/admin/kudos/:id` | admin | `{ reason }` | 204 | 400, 401, 403, 404 |

### 2.4 Frontend Components

```
App (index.html + app.js)
├── LoginForm            shown when signed out
└── Dashboard            shown when signed in
    ├── Header           name, role badge, sign-out button
    ├── KudosForm        colleague dropdown, message box, character counter, submit, error area
    ├── KudosFeed        list of KudosCard + "Load more"
    │   └── KudosCard    giver → recipient, message (plain text), time
    └── ModerationPanel  admins only: every kudos with status, Hide/Unhide/Delete buttons
```

Interactions: submitting the form calls `POST /api/kudos`, then puts the new card at the top of the feed. Moderation buttons ask for a reason, call the admin API, then refresh the feed and panel.

### 2.5 Security

- **Authentication:** scrypt password hashing with a random salt; timing-safe comparison; random 32-byte session tokens in HTTP-only, SameSite=Strict cookies.
- **Authorization:** middleware checks `requireUser` and `requireAdmin` on the server. The UI hiding the admin panel is never the only protection.
- **Input sanitization:** trim, remove control characters, enforce length; parameterized SQL everywhere (no string-built queries).
- **XSS protection:** messages are rendered with `textContent`, never `innerHTML`.
- **Abuse protection:** per-user rate limit and duplicate check (see edge cases).
- **Headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and a strict Content Security Policy.

### 2.6 Performance

- Cursor pagination (`before=<id>`) instead of loading the whole table.
- Database index on `(is_visible, created_at)`.
- Feed limit capped at 50 per request.
- Static files served with caching headers. A shared cache (such as Redis) for the feed is a future option if traffic grows.

### 2.7 Error Handling and Logging

- Input problems return 4xx with a readable message. Unexpected problems return 500 with a generic message, and the details go to the log only.
- One central Express error handler.
- JSON log lines with time, level, event, and user id (never passwords or full messages).

---

## 3. Implementation Plan

| # | Task | Depends on |
|---|---|---|
| 1 | Project setup: `package.json`, folder structure, `.gitignore` | none |
| 2 | Database module: schema, indexes, seed users (one admin) | 1 |
| 3 | Auth: password hashing, sessions, login/logout, `requireUser`/`requireAdmin` | 2 |
| 4 | Kudos API: list (paginated), create with validation, duplicate and rate-limit checks | 3 |
| 5 | Moderation API: admin list, hide/unhide, delete, `moderation_log` | 4 |
| 6 | Error handler, logger, security headers | 3 |
| 7 | Frontend: login, form, feed, moderation panel, responsive CSS | 4, 5 |
| 8 | Automated tests | 4, 5 |
| 9 | README and run instructions | 7, 8 |

### 3.1 Testing Strategy

Automated API tests with `node --test` against an in-memory database:
- Sign-in success and failure; unauthenticated requests get 401.
- Kudos create: success, empty message, over 500 characters, self-kudos, unknown recipient, duplicate (409), rate limit (429).
- Feed: newest first, pagination cursor works, hidden kudos excluded.
- Moderation: non-admin gets 403; hide requires a reason; hidden kudos leave the feed; unhide restores it; delete removes it and writes to `moderation_log`.
- Manual check of the UI on phone and desktop widths.

### 3.2 Deployment Considerations

- Settings come from environment variables: `PORT`, `DB_PATH`, `NODE_ENV`.
- In production: run behind HTTPS so cookies can be marked `Secure`; move from SQLite to PostgreSQL; store sessions in a shared store instead of memory; replace seeded demo accounts with the company's single sign-on.
- `npm test` should run in CI before every deploy.
