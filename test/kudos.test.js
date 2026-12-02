process.env.NODE_ENV = 'test';
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase, DEMO_PASSWORD } = require('../src/db');
const { createApp } = require('../src/app');

let server, base, db;

async function call(path, { method = 'GET', body, cookie } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function login(email) {
  const res = await call('/api/auth/login', { method: 'POST', body: { email, password: DEMO_PASSWORD } });
  assert.equal(res.status, 200);
  return { cookie: res.headers.get('set-cookie').split(';')[0], user: res.body.user };
}

const id = (email) => db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;

before(async () => {
  db = openDatabase(':memory:');
  server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

describe('authentication', () => {
  test('rejects a wrong password', async () => {
    const res = await call('/api/auth/login', { method: 'POST', body: { email: 'jordan@example.com', password: 'nope' } });
    assert.equal(res.status, 401);
  });
  test('kudos API requires sign-in', async () => {
    assert.equal((await call('/api/kudos')).status, 401);
    assert.equal((await call('/api/kudos', { method: 'POST', body: {} })).status, 401);
  });
  test('colleague list excludes the signed-in user', async () => {
    const { cookie, user } = await login('jordan@example.com');
    const res = await call('/api/users', { cookie });
    assert.equal(res.status, 200);
    assert.ok(res.body.length > 0);
    assert.ok(!res.body.some((u) => u.id === user.id));
  });
});

describe('giving kudos', () => {
  test('creates kudos and shows it at the top of the feed', async () => {
    const { cookie } = await login('jordan@example.com');
    const res = await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: id('priya@example.com'), message: '  Great demo today!  ' } });
    assert.equal(res.status, 201);
    assert.equal(res.body.kudos.message, 'Great demo today!');
    const feed = await call('/api/kudos', { cookie });
    assert.equal(feed.body.items[0].id, res.body.kudos.id);
  });
  test('validates input', async () => {
    const { cookie, user } = await login('marcus@example.com');
    const to = id('sofia@example.com');
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: to, message: '   ' } })).status, 400);
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: to, message: 'x'.repeat(501) } })).status, 400);
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: user.id, message: 'Me!' } })).status, 400);
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: 9999, message: 'Hi' } })).status, 400);
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: to, message: 'x'.repeat(500) } })).status, 201);
  });
  test('blocks duplicate submissions', async () => {
    const { cookie } = await login('sofia@example.com');
    const body = { toUserId: id('marcus@example.com'), message: 'Thanks for covering my shift' };
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body })).status, 201);
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body })).status, 409);
  });
  test('rate limits spam after 10 per hour', async () => {
    const { cookie } = await login('priya@example.com');
    const to = id('jordan@example.com');
    for (let i = 1; i <= 10; i++) {
      assert.equal((await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: to, message: `Thanks #${i}` } })).status, 201);
    }
    assert.equal((await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: to, message: 'Thanks #11' } })).status, 429);
  });
  test('paginates the feed with a cursor', async () => {
    const { cookie } = await login('jordan@example.com');
    const page1 = await call('/api/kudos?limit=5', { cookie });
    assert.equal(page1.body.items.length, 5);
    assert.ok(page1.body.nextCursor);
    const page2 = await call(`/api/kudos?limit=5&before=${page1.body.nextCursor}`, { cookie });
    assert.ok(page2.body.items.every((k) => k.id < page1.body.nextCursor));
  });
});

describe('moderation', () => {
  let kudosId;
  before(async () => {
    const { cookie } = await login('marcus@example.com');
    const res = await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: id('jordan@example.com'), message: 'Something inappropriate' } });
    kudosId = res.body.kudos.id;
  });

  test('non-admins get 403', async () => {
    const { cookie } = await login('jordan@example.com');
    assert.equal((await call('/api/admin/kudos', { cookie })).status, 403);
    assert.equal((await call(`/api/admin/kudos/${kudosId}`, { method: 'PATCH', cookie, body: { isVisible: false, reason: 'x' } })).status, 403);
    assert.equal((await call(`/api/admin/kudos/${kudosId}`, { method: 'DELETE', cookie, body: { reason: 'x' } })).status, 403);
  });
  test('hiding requires a reason', async () => {
    const { cookie } = await login('admin@example.com');
    assert.equal((await call(`/api/admin/kudos/${kudosId}`, { method: 'PATCH', cookie, body: { isVisible: false } })).status, 400);
  });
  test('hidden kudos leave the public feed, unhide restores it', async () => {
    const admin = await login('admin@example.com');
    const user = await login('jordan@example.com');
    const hide = await call(`/api/admin/kudos/${kudosId}`, { method: 'PATCH', cookie: admin.cookie, body: { isVisible: false, reason: 'Inappropriate language' } });
    assert.equal(hide.status, 200);
    assert.equal(hide.body.kudos.isVisible, false);
    assert.equal(hide.body.kudos.moderation.reason, 'Inappropriate language');
    let feed = await call('/api/kudos?limit=50', { cookie: user.cookie });
    assert.ok(!feed.body.items.some((k) => k.id === kudosId));
    const all = await call('/api/admin/kudos?limit=100', { cookie: admin.cookie });
    assert.ok(all.body.items.some((k) => k.id === kudosId && !k.isVisible));
    await call(`/api/admin/kudos/${kudosId}`, { method: 'PATCH', cookie: admin.cookie, body: { isVisible: true } });
    feed = await call('/api/kudos?limit=50', { cookie: user.cookie });
    assert.ok(feed.body.items.some((k) => k.id === kudosId));
  });
  test('delete removes kudos and keeps an audit record', async () => {
    const { cookie } = await login('admin@example.com');
    assert.equal((await call(`/api/admin/kudos/${kudosId}`, { method: 'DELETE', cookie, body: { reason: 'Spam' } })).status, 204);
    assert.equal((await call(`/api/admin/kudos/${kudosId}`, { method: 'DELETE', cookie, body: { reason: 'Spam' } })).status, 404);
    const actions = db.prepare('SELECT action FROM moderation_log WHERE kudos_id = ? ORDER BY id').all(kudosId).map((r) => r.action);
    assert.deepEqual(actions, ['hide', 'unhide', 'delete']);
  });
});

describe('security', () => {
  test('stores messages as text and sends security headers', async () => {
    const { cookie } = await login('sofia@example.com');
    const res = await call('/api/kudos', { method: 'POST', cookie, body: { toUserId: id('priya@example.com'), message: '<script>alert(1)</script>' } });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  });
});
