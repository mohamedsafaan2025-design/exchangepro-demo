// MS System v2 - shared core: helpers, auth, permissions, router

export const SESSION_HOURS = 12;
export const PBKDF2_ITER = 100000; // Workers WebCrypto max
export const MAX_BAD = 5;
export const LOCK_MIN = 15;

export const PERMS = {
  'dash.view': 'لوحة التحكم',
  'rates.view': 'عرض الأسعار',
  'rates.edit': 'تعديل الأسعار',
  'cust.view': 'عرض العملاء',
  'cust.edit': 'إضافة وتعديل العملاء',
  'trx.create': 'إرسال حوالة',
  'trx.view': 'عرض الحوالات والإيصالات',
  'trx.cancel': 'إلغاء حوالة',
  'trx.override': 'تجاوز الحدود',
  'fx.create': 'صرف عملات',
  'xcfg.edit': 'إعدادات الصرافة والحدود',
  'hr.view': 'عرض الموارد البشرية',
  'hr.edit': 'تعديل الموظفين والحضور والإجازات',
  'hr.approve': 'اعتماد الإجازات والطلبات',
  'hr.pay': 'الرواتب',
  'ibx.view': 'عرض المحادثات',
  'ibx.reply': 'متابعة المحادثات (ملاحظات وتعيين وإنهاء)',
  'rep.view': 'التقارير ولوحة الإدارة',
  'users.manage': 'إدارة المستخدمين',
  'audit.view': 'سجل العمليات',
};

export const CASHIER = ['dash.view', 'rates.view', 'cust.view', 'cust.edit', 'trx.create', 'trx.view', 'fx.create'];
export const ROLES = {
  owner:   { name: 'المالك',  perms: Object.keys(PERMS) },
  admin:   { name: 'مدير النظام', perms: Object.keys(PERMS) },
  manager: { name: 'مدير فرع', perms: [...CASHIER, 'rates.edit', 'trx.cancel', 'trx.override', 'audit.view', 'hr.view', 'hr.approve', 'ibx.view', 'ibx.reply', 'rep.view'] },
  cashier: { name: 'كاشير',   perms: CASHIER },
  cs:      { name: 'خدمة العملاء', perms: ['dash.view', 'rates.view', 'cust.view', 'cust.edit', 'trx.view', 'ibx.view', 'ibx.reply'] },
  hr:      { name: 'موارد بشرية', perms: ['dash.view', 'rates.view', 'hr.view', 'hr.edit', 'hr.approve', 'hr.pay'] },
  viewer:  { name: 'مشاهد',   perms: ['dash.view', 'rates.view', 'cust.view', 'trx.view'] },
};

// ---------- helpers ----------
export const enc = new TextEncoder();
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
export const now = () => Date.now();

export async function pbkdf2(pass, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: iter }, key, 256);
  return hex(bits);
}
export function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
export const fail = (status, msg) => { throw new HttpError(status, msg); };

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function getCookie(req, name) {
  const c = req.headers.get('cookie') || '';
  for (const part of c.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}
export function sessionCookie(token, maxAge) {
  return `ms2_s=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

export const cleanU = (u) => String(u || '').trim().toLowerCase();
export const validU = (u) => /^[a-z0-9._-]{3,32}$/.test(u);
export const validPass = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128;

export function permsOf(user) {
  const base = ROLES[user.role]?.perms || [];
  let extra = [];
  try { extra = JSON.parse(user.perms || '[]'); } catch {}
  return [...new Set([...base, ...extra.filter((p) => p in PERMS)])];
}
export const publicUser = (x) => ({
  u: x.u, name: x.name, role: x.role, br: x.br || '', active: !!x.active,
  perms: permsOf(x), extra: (() => { try { return JSON.parse(x.perms || '[]'); } catch { return []; } })(),
  locked: x.lock_until > now(), must_change: !!x.must_change, last: x.last || null,
});

export async function audit(ctx, act, ref = null, info = null) {
  const { env, co, user, ip } = ctx;
  await env.DB.prepare('INSERT INTO v2_audit (co, at, u, act, ref, info, ip) VALUES (?,?,?,?,?,?,?)')
    .bind(co, now(), user?.u || null, act, ref, info ? JSON.stringify(info) : null, ip).run();
}

export async function body(req) {
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) fail(415, 'نوع الطلب غير مدعوم');
  try { return await req.json(); } catch { fail(400, 'بيانات غير صالحة'); }
}

// ---------- auth ----------
export async function loadSession(ctx) {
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
export function need(ctx, perm) {
  if (!ctx.user) fail(401, 'يجب تسجيل الدخول');
  if (perm && ctx.user.must_change) fail(403, 'يجب تغيير كلمة المرور أولاً');
  if (perm && !permsOf(ctx.user).includes(perm)) fail(403, 'ليس لديك صلاحية');
}
export async function makeUserRow(pass) {
  const salt = rand(16);
  return { salt, h: await pbkdf2(pass, salt, PBKDF2_ITER), iter: PBKDF2_ITER };
}
export async function usersCount(ctx) {
  const r = await ctx.env.DB.prepare('SELECT COUNT(*) n FROM v2_users WHERE co = ?').bind(ctx.co).first();
  return r.n;
}

// ---------- rates ----------
export const liveKey = (co) => `co:${co}:ratelist`;
export const v2Key = (co) => `v2:co:${co}:ratelist`;
export async function kvGet(env, k) {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first();
  if (!r || r.v == null) return null;
  try { return JSON.parse(r.v); } catch { return null; }
}
export async function kvPut(env, k, v) {
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .bind(k, JSON.stringify(v)).run();
}
export function cleanList(list) {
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
export function diffChanges(oldList, newList, prevChg, at) {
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

// ---------- router ----------
export const routes = [];
export const on = (method, path, fn) => routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });
