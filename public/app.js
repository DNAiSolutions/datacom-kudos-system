// Kudos frontend. All user text is rendered with textContent (never innerHTML) to block XSS.
const $ = (id) => document.getElementById(id);
let me = null;
let feedCursor = null;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c);
  return node;
}

function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
  return new Date(iso).toLocaleDateString();
}

// ---------- Views ----------
function show(view) {
  $('login-view').hidden = view !== 'login';
  $('dashboard-view').hidden = view !== 'dashboard';
}

async function start() {
  try {
    me = (await api('/api/me')).user;
    await openDashboard();
  } catch {
    show('login');
  }
}

async function openDashboard() {
  show('dashboard');
  $('me-name').textContent = me.name;
  $('me-role').hidden = me.role !== 'admin';
  $('moderation').hidden = me.role !== 'admin';
  await Promise.all([loadColleagues(), loadFeed(true), me.role === 'admin' ? loadModeration() : null]);
}

// ---------- LoginForm ----------
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  $('login-error').textContent = '';
  try {
    me = (await api('/api/auth/login', { method: 'POST', body: Object.fromEntries(form) })).user;
    e.target.reset();
    await openDashboard();
  } catch (err) {
    $('login-error').textContent = err.message;
  }
});

$('logout').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  me = null;
  show('login');
});

// ---------- KudosForm ----------
async function loadColleagues() {
  const select = $('colleague');
  select.length = 1;
  for (const u of await api('/api/users')) select.append(el('option', { value: u.id, textContent: u.name }));
}

$('message').addEventListener('input', (e) => {
  $('counter').textContent = `${e.target.value.length} / 500`;
});

$('kudos-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  $('kudos-error').textContent = '';
  $('kudos-success').textContent = '';
  const toUserId = $('colleague').value;
  const message = $('message').value;
  if (!toUserId) return ($('kudos-error').textContent = 'Please choose a colleague.');
  if (!message.trim()) return ($('kudos-error').textContent = 'Message cannot be empty.');

  btn.disabled = true; // prevents double-click duplicates
  try {
    const { kudos } = await api('/api/kudos', { method: 'POST', body: { toUserId: Number(toUserId), message } });
    $('feed').prepend(kudosCard(kudos));
    $('feed-empty').hidden = true;
    e.target.reset();
    $('counter').textContent = '0 / 500';
    $('kudos-success').textContent = `Kudos sent to ${kudos.to.name}!`;
    if (me.role === 'admin') loadModeration();
  } catch (err) {
    $('kudos-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

// ---------- KudosFeed ----------
function kudosCard(k) {
  return el('li', { className: 'kudos-card' },
    el('div', { className: 'who', textContent: `${k.from.name} → ${k.to.name}` }),
    el('p', { className: 'msg', textContent: k.message }),
    el('time', { dateTime: k.createdAt, textContent: timeAgo(k.createdAt) }));
}

async function loadFeed(reset = false) {
  if (reset) { $('feed').replaceChildren(); feedCursor = null; }
  const qs = feedCursor ? `?before=${feedCursor}` : '';
  const { items, nextCursor } = await api(`/api/kudos${qs}`);
  for (const k of items) $('feed').append(kudosCard(k));
  feedCursor = nextCursor;
  $('load-more').hidden = !nextCursor;
  $('feed-empty').hidden = $('feed').children.length > 0;
}

$('load-more').addEventListener('click', () => loadFeed());

// ---------- ModerationPanel ----------
async function loadModeration() {
  const { items } = await api('/api/admin/kudos?limit=100');
  const rows = items.map((k) => {
    const status = k.isVisible
      ? el('span', { textContent: 'Visible' })
      : el('span', { className: 'status-hidden', textContent: `Hidden: ${k.moderation?.reason || ''}` });
    const toggle = el('button', { className: 'small', textContent: k.isVisible ? 'Hide' : 'Unhide' });
    toggle.addEventListener('click', () => moderate(k, !k.isVisible));
    const del = el('button', { className: 'small danger', textContent: 'Delete' });
    del.addEventListener('click', () => removeKudos(k));
    return el('tr', {},
      el('td', { textContent: `${k.from.name} → ${k.to.name}` }),
      el('td', { className: 'msg', textContent: k.message }),
      el('td', {}, status),
      el('td', {}, el('div', { className: 'actions' }, toggle, del)));
  });
  $('mod-rows').replaceChildren(...rows);
}

async function moderate(k, isVisible) {
  const reason = isVisible ? '' : prompt('Reason for hiding this kudos:');
  if (!isVisible && !reason) return;
  try {
    await api(`/api/admin/kudos/${k.id}`, { method: 'PATCH', body: { isVisible, reason } });
    await Promise.all([loadFeed(true), loadModeration()]);
  } catch (err) { alert(err.message); }
}

async function removeKudos(k) {
  const reason = prompt('This permanently deletes the kudos. Reason:');
  if (!reason) return;
  try {
    await api(`/api/admin/kudos/${k.id}`, { method: 'DELETE', body: { reason } });
    await Promise.all([loadFeed(true), loadModeration()]);
  } catch (err) { alert(err.message); }
}

start();
