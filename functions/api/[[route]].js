// MS System v2 - API (Cloudflare Pages Functions)
// Phase 1: setup, login/logout, users & permissions, rates, audit log.

const SESSION_HOURS = 12;
const PBKDF2_ITER = 100000; // Workers WebCrypto max
const MAX_BAD = 5;
const LOCK_MIN = 15;

export const PERMS = {
  'dash.view': 'لوحة التحكم',
  'rates.view': 'عرض الأسعار',
  'rates.edit': 'تعديل الأسعار',
  'users.manage': 'إدارة المستخدمين',
  'audit.view': 'سجل العمليات',
};

export const ROLES = {
  owner:   { name: 'المالك',  perms: Object.keys(PERMS) },
  admin:   { name: 'مدير النظام', perms: Object.keys(PERMS) },
  manager: { name: 'مدير فرع', perms: ['dash.view', 'rates.view', 'rates.edit', 'audit.view'] },
  cashier: { name: 'كاشير',   perms: ['dash.view', 'rates.view'] },
  hr:      { name: 'موارد بشرية', perms: ['dash.view', 'rates.view'] },
  viewer:  { name: 'مشاهد',   perms: ['dash.view', 'rates.view'] },
};

// ---------- helpers ----------
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const now = () => Date.now();

async function pbkdf2(pass, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: iter }, key, 256);
  return hex(bits);
}
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const fail = (status, msg) => { throw new HttpError(status, msg); };

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

function getCookie(req, name) {
  const c = req.headers.get('cookie') || '';
  for (const part of c.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}
function sessionCookie(token, maxAge) {
  return `ms2_s=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

const cleanU = (u) => String(u || '').trim().toLowerCase();
const validU = (u) => /^[a-z0-9._-]{3,32}$/.test(u);
const validPass = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128;

function permsOf(user) {
  const base = ROLES[user.role]?.perms || [];
  let extra = [];
  try { extra = JSON.parse(user.perms || '[]'); } catch {}
  return [...new Set([...base, ...extra.filter((p) => p in PERMS)])];
}
const publicUser = (x) => ({
  u: x.u, name: x.name, role: x.role, br: x.br || '', active: !!x.active,
  perms: permsOf(x), extra: (() => { try { return JSON.parse(x.perms || '[]'); } catch { return []; } })(),
  locked: x.lock_until > now(), must_change: !!x.must_change, last: x.last || null,
});

async function audit(ctx, act, ref = null, info = null) {
  const { env, co, user, ip } = ctx;
  await env.DB.prepare('INSERT INTO v2_audit (co, at, u, act, ref, info, ip) VALUES (?,?,?,?,?,?,?)')
    .bind(co, now(), user?.u || null, act, ref, info ? JSON.stringify(info) : null, ip).run();
}

async function body(req) {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) fail(415, 'نوع الطلب غير مدعوم');
  try { return await req.json(); } catch { fail(400, 'بيانات غير صالحة'); }
}

// ---------- auth ----------
async function loadSession(ctx) {
  const token = getCookie(ctx.req, 'ms2_s');
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const h = await sha256(token);
  const row = await ctx.env.DB.prepare(
    `SELECT s.exp, u.* FROM v2_sessions s JOIN v2_users u ON u.co = s.co AND u.u = s.u WHERE s.h = ? AND s.co = ?`
  ).bind(h, ctx.co).first();
  if (!row || row.exp < now() || !row.active) return null;
  ctx.sessionHash = h;
  return row;
}
function need(ctx, perm) {
  if (!ctx.user) fail(401, 'يجب تسجيل الدخول');
  if (perm && !permsOf(ctx.user).includes(perm)) fail(403, 'ليس لديك صلاحية');
}
async function makeUserRow(pass) {
  const salt = rand(16);
  return { salt, h: await pbkdf2(pass, salt, PBKDF2_ITER), iter: PBKDF2_ITER };
}
async function usersCount(ctx) {
  const r = await ctx.env.DB.prepare('SELECT COUNT(*) n FROM v2_users WHERE co = ?').bind(ctx.co).first();
  return r.n;
}

// ---------- rates ----------
const liveKey = (co) => `co:${co}:ratelist`;
const v2Key = (co) => `v2:co:${co}:ratelist`;
async function kvGet(env, k) {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first();
  if (!r || r.v == null) return null;
  try { return JSON.parse(r.v); } catch { return null; }
}
async function kvPut(env, k, v) {
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .bind(k, JSON.stringify(v)).run();
}
function cleanList(list) {
  if (!Array.isArray(list) || list.length > 100) fail(400, 'قائمة الأسعار غير صالحة');
  const s = (x, n = 60) => String(x ?? '').trim().slice(0, n);
  const num = (x) => { const t = s(x, 20); if (t && !/^\d+(\.\d+)?$/.test(t)) fail(400, `قيمة غير صالحة: ${t}`); return t; };
  return list.map((c) => {
    const cur = s(c.cur, 6).toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) fail(400, `رمز عملة غير صالح: ${cur}`);
    const tiers = Array.isArray(c.tiers) ? c.tiers.slice(0, 50) : [];
    return {
      cur, note: s(c.note, 200),
      tiers: tiers.map((t) => ({
        agent: s(t.agent) || 'All Agents', upTo: num(t.upTo), from: num(t.from), to: num(t.to),
        comm: num(t.comm), unit: s(t.unit, 10) || 'fc', note: s(t.note, 200),
      })),
    };
  });
}
function diffChanges(oldList, newList, prevChg, at) {
  const chg = { ...(prevChg || {}) };
  const idx = {};
  for (const c of oldList || []) for (const t of c.tiers || []) idx[`${c.cur}|${String(t.agent).toUpperCase()}|${t.upTo || ''}`] = t.from;
  const changed = [];
  for (const c of newList) for (const t of c.tiers) {
    const k = `${c.cur}|${String(t.agent).toUpperCase()}|${t.upTo || ''}`;
    if (idx[k] !== undefined && idx[k] !== t.from) { chg[k] = { was: idx[k], at }; changed.push({ k, was: idx[k], now: t.from }); }
    else if (idx[k] === undefined) changed.push({ k, was: null, now: t.from });
  }
  return { chg, changed };
}

// ---------- routes ----------
const routes = [];
const on = (method, path, fn) => routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

on('GET', '/api/status', async (ctx) => json({ setup: (await usersCount(ctx)) === 0, co: ctx.co }));

on('POST', '/api/setup', async (ctx) => {
  const b = await body(ctx.req);
  if (!ctx.env.SETUP_KEY) fail(503, 'لم يتم ضبط مفتاح التهيئة SETUP_KEY');
  if (!safeEq(await sha256(String(b.key || '')), await sha256(ctx.env.SETUP_KEY))) fail(403, 'مفتاح التهيئة غير صحيح');
  if ((await usersCount(ctx)) > 0) fail(409, 'تمت التهيئة مسبقاً');
  const u = cleanU(b.u);
  if (!validU(u)) fail(400, 'اسم المستخدم: 3-32 حرف إنجليزي أو أرقام');
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const name = String(b.name || '').trim().slice(0, 60) || u;
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.prepare('INSERT INTO v2_users (co,u,name,role,salt,h,iter,"by",at) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(ctx.co, u, name, 'owner', p.salt, p.h, p.iter, 'setup', now()).run();
  ctx.user = { u };
  await audit(ctx, 'setup', u);
  return json({ ok: true });
});

on('POST', '/api/login', async (ctx) => {
  const b = await body(ctx.req);
  const u = cleanU(b.u);
  const pass = String(b.pass || '');
  const row = await ctx.env.DB.prepare('SELECT * FROM v2_users WHERE co = ? AND u = ?').bind(ctx.co, u).first();
  if (row && row.lock_until > now()) fail(423, `الحساب مقفل مؤقتاً. حاول بعد ${Math.ceil((row.lock_until - now()) / 60000)} دقيقة`);
  const h = await pbkdf2(pass, row?.salt || 'x'.repeat(32), row?.iter || PBKDF2_ITER);
  if (!row || !row.active || !safeEq(h, row.h)) {
    if (row) {
      const bad = row.bad + 1;
      const lock = bad >= MAX_BAD ? now() + LOCK_MIN * 60000 : 0;
      await ctx.env.DB.prepare('UPDATE v2_users SET bad = ?, lock_until = ? WHERE co = ? AND u = ?')
        .bind(lock ? 0 : bad, lock, ctx.co, u).run();
    }
    await audit(ctx, 'login.fail', u);
    fail(401, 'اسم المستخدم أو كلمة المرور غير صحيحة');
  }
  const token = rand(32);
  const exp = now() + SESSION_HOURS * 3600000;
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO v2_sessions (h,co,u,ip,ua,at,exp) VALUES (?,?,?,?,?,?,?)')
      .bind(await sha256(token), ctx.co, u, ctx.ip, (ctx.req.headers.get('user-agent') || '').slice(0, 200), now(), exp),
    ctx.env.DB.prepare('UPDATE v2_users SET bad = 0, lock_until = 0, last = ? WHERE co = ? AND u = ?').bind(now(), ctx.co, u),
    ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE exp < ?').bind(now()),
  ]);
  ctx.user = row;
  await audit(ctx, 'login', u);
  return json({ ok: true, user: publicUser(row) }, 200, { 'set-cookie': sessionCookie(token, SESSION_HOURS * 3600) });
});

on('POST', '/api/logout', async (ctx) => {
  if (ctx.sessionHash) await ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE h = ?').bind(ctx.sessionHash).run();
  if (ctx.user) await audit(ctx, 'logout', ctx.user.u);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
});

on('GET', '/api/me', async (ctx) => {
  need(ctx);
  return json({ user: publicUser(ctx.user), roles: ROLES, perms: PERMS, ratesLive: ctx.env.RATES_WRITE_LIVE === '1' });
});

on('POST', '/api/me/password', async (ctx) => {
  need(ctx);
  const b = await body(ctx.req);
  if (!safeEq(await pbkdf2(String(b.old || ''), ctx.user.salt, ctx.user.iter), ctx.user.h)) fail(400, 'كلمة المرور الحالية غير صحيحة');
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE v2_users SET salt=?, h=?, iter=?, must_change=0 WHERE co=? AND u=?').bind(p.salt, p.h, p.iter, ctx.co, ctx.user.u),
    ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE co=? AND u=? AND h<>?').bind(ctx.co, ctx.user.u, ctx.sessionHash),
  ]);
  await audit(ctx, 'password.change', ctx.user.u);
  return json({ ok: true });
});

// users
on('GET', '/api/users', async (ctx) => {
  need(ctx, 'users.manage');
  const { results } = await ctx.env.DB.prepare('SELECT * FROM v2_users WHERE co = ? ORDER BY active DESC, name').bind(ctx.co).all();
  return json({ users: results.map(publicUser) });
});

function checkRoleChange(ctx, role) {
  if (!(role in ROLES)) fail(400, 'دور غير صالح');
  if (role === 'owner' && ctx.user.role !== 'owner') fail(403, 'فقط المالك يمكنه تعيين مالك');
}
const cleanExtra = (x) => JSON.stringify((Array.isArray(x) ? x : []).filter((p) => p in PERMS));

on('POST', '/api/users', async (ctx) => {
  need(ctx, 'users.manage');
  const b = await body(ctx.req);
  const u = cleanU(b.u);
  if (!validU(u)) fail(400, 'اسم المستخدم: 3-32 حرف إنجليزي أو أرقام');
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const role = b.role || 'cashier';
  checkRoleChange(ctx, role);
  const exists = await ctx.env.DB.prepare('SELECT 1 FROM v2_users WHERE co=? AND u=?').bind(ctx.co, u).first();
  if (exists) fail(409, 'اسم المستخدم موجود');
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.prepare('INSERT INTO v2_users (co,u,name,role,perms,br,salt,h,iter,must_change,"by",at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)')
    .bind(ctx.co, u, String(b.name || u).trim().slice(0, 60), role, cleanExtra(b.extra), String(b.br || '').slice(0, 40), p.salt, p.h, p.iter, ctx.user.u, now()).run();
  await audit(ctx, 'user.create', u, { role });
  return json({ ok: true });
});

on('PUT', '/api/users/:u', async (ctx, { u }) => {
  need(ctx, 'users.manage');
  const b = await body(ctx.req);
  const row = await ctx.env.DB.prepare('SELECT * FROM v2_users WHERE co=? AND u=?').bind(ctx.co, u).first();
  if (!row) fail(404, 'المستخدم غير موجود');
  if (row.role === 'owner' && ctx.user.role !== 'owner') fail(403, 'لا يمكن تعديل حساب المالك');
  const role = b.role ?? row.role;
  if (role !== row.role) checkRoleChange(ctx, role);
  const active = b.active === undefined ? row.active : (b.active ? 1 : 0);
  if (u === ctx.user.u && (!active || role !== row.role)) fail(400, 'لا يمكنك تعطيل حسابك أو تغيير دورك');
  if (row.role === 'owner' && (role !== 'owner' || !active)) {
    const n = await ctx.env.DB.prepare("SELECT COUNT(*) n FROM v2_users WHERE co=? AND role='owner' AND active=1").bind(ctx.co).first();
    if (n.n <= 1) fail(400, 'يجب أن يبقى مالك واحد فعّال على الأقل');
  }
  const stmts = [ctx.env.DB.prepare('UPDATE v2_users SET name=?, role=?, perms=?, br=?, active=?, lock_until=? WHERE co=? AND u=?')
    .bind(String(b.name ?? row.name).trim().slice(0, 60), role, b.extra ? cleanExtra(b.extra) : row.perms,
      String(b.br ?? row.br ?? '').slice(0, 40), active, b.unlock ? 0 : row.lock_until, ctx.co, u)];
  if (!active) stmts.push(ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE co=? AND u=?').bind(ctx.co, u));
  await ctx.env.DB.batch(stmts);
  await audit(ctx, 'user.update', u, { role, active: !!active });
  return json({ ok: true });
});

on('POST', '/api/users/:u/reset', async (ctx, { u }) => {
  need(ctx, 'users.manage');
  const b = await body(ctx.req);
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const row = await ctx.env.DB.prepare('SELECT role FROM v2_users WHERE co=? AND u=?').bind(ctx.co, u).first();
  if (!row) fail(404, 'المستخدم غير موجود');
  if (row.role === 'owner' && ctx.user.role !== 'owner') fail(403, 'لا يمكن تعديل حساب المالك');
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE v2_users SET salt=?, h=?, iter=?, must_change=1, bad=0, lock_until=0 WHERE co=? AND u=?').bind(p.salt, p.h, p.iter, ctx.co, u),
    ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE co=? AND u=?').bind(ctx.co, u),
  ]);
  await audit(ctx, 'user.reset', u);
  return json({ ok: true });
});

// rates
on('GET', '/api/rates', async (ctx) => {
  need(ctx, 'rates.view');
  const live = ctx.env.RATES_WRITE_LIVE === '1';
  const liveData = await kvGet(ctx.env, liveKey(ctx.co));
  const v2Data = live ? null : await kvGet(ctx.env, v2Key(ctx.co));
  const data = v2Data || liveData || { list: [], chg: {}, at: null, by: null };
  return json({ ...data, source: v2Data ? 'v2' : 'live', writesLive: live, liveAt: liveData?.at || null });
});

on('PUT', '/api/rates', async (ctx) => {
  need(ctx, 'rates.edit');
  const b = await body(ctx.req);
  const list = cleanList(b.list);
  const live = ctx.env.RATES_WRITE_LIVE === '1';
  const key = live ? liveKey(ctx.co) : v2Key(ctx.co);
  const prev = (await kvGet(ctx.env, key)) || (await kvGet(ctx.env, liveKey(ctx.co))) || { list: [], chg: {} };
  if (b.baseAt !== undefined && prev.at && b.baseAt !== prev.at) fail(409, 'تم تعديل الأسعار من مستخدم آخر. حدّث الصفحة وأعد المحاولة');
  const at = new Date().toISOString();
  const { chg, changed } = diffChanges(prev.list, list, prev.chg, at);
  const next = { list, chg, at, by: ctx.user.name };
  const vers = (await kvGet(ctx.env, key + ':vers')) || [];
  if (prev.list?.length) vers.unshift({ at: prev.at, by: prev.by, list: prev.list });
  await kvPut(ctx.env, key + ':vers', vers.slice(0, 20));
  await kvPut(ctx.env, key, next);
  await audit(ctx, 'rates.update', live ? 'live' : 'v2', { changed: changed.slice(0, 50) });
  return json({ ok: true, at, changed });
});

on('GET', '/api/rates/versions', async (ctx) => {
  need(ctx, 'rates.view');
  const key = ctx.env.RATES_WRITE_LIVE === '1' ? liveKey(ctx.co) : v2Key(ctx.co);
  let vers = await kvGet(ctx.env, key + ':vers');
  if (!vers) vers = (await kvGet(ctx.env, liveKey(ctx.co) + ':vers')) || [];
  return json({ versions: vers.map((v) => ({ at: v.at, by: v.by, list: v.list })) });
});

// audit + dashboard
on('GET', '/api/audit', async (ctx) => {
  need(ctx, 'audit.view');
  const limit = Math.min(500, Math.max(1, parseInt(ctx.url.searchParams.get('limit') || '100', 10) || 100));
  const { results } = await ctx.env.DB.prepare('SELECT at,u,act,ref,info,ip FROM v2_audit WHERE co=? ORDER BY id DESC LIMIT ?').bind(ctx.co, limit).all();
  return json({ items: results });
});

on('GET', '/api/dash', async (ctx) => {
  need(ctx, 'dash.view');
  const [emp, users, ibx] = await Promise.all([
    ctx.env.DB.prepare('SELECT COUNT(*) n, COUNT(DISTINCT br) b FROM stf_emp WHERE co=? AND act=1').bind(ctx.co).first().catch(() => null),
    ctx.env.DB.prepare('SELECT COUNT(*) n FROM v2_users WHERE co=? AND active=1').bind(ctx.co).first(),
    ctx.env.DB.prepare('SELECT COUNT(*) n, SUM(unread>0) u FROM ibx_conv WHERE co=? AND done=0').bind(ctx.co).first().catch(() => null),
  ]);
  const rates = await kvGet(ctx.env, ctx.env.RATES_WRITE_LIVE === '1' ? liveKey(ctx.co) : v2Key(ctx.co)) || await kvGet(ctx.env, liveKey(ctx.co));
  return json({
    employees: emp?.n ?? 0, branches: emp?.b ?? 0, users: users.n,
    openChats: ibx?.n ?? 0, unreadChats: ibx?.u ?? 0,
    ratesAt: rates?.at || null, ratesBy: rates?.by || null,
    rates: (rates?.list || []).map((c) => ({ cur: c.cur, from: c.tiers?.[0]?.from || '' })),
  });
});

// ---------- entry ----------
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const ctx = { req: request, env, url, co: env.CO || '1001', ip: request.headers.get('cf-connecting-ip') || '127.0.0.1', user: null };
  try {
    if (!env.DB) fail(500, 'قاعدة البيانات غير مربوطة (DB)');
    ctx.user = await loadSession(ctx);
    for (const r of routes) {
      if (r.method !== request.method) continue;
      const m = url.pathname.match(r.re);
      if (m) return await r.fn(ctx, Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)])));
    }
    fail(404, 'غير موجود');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    if (String(e.message).includes('no such table: v2_')) return json({ error: 'لم يتم تطبيق ترحيل قاعدة البيانات. شغّل: npm run db:local أو npm run db:remote' }, 500);
    console.error(e);
    return json({ error: 'خطأ في الخادم' }, 500);
  }
}
