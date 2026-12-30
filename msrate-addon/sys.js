// 🧭 System-wide tools (asked 27 Dec): one search for the whole system, an alerts list (🔔), an activity log for the admin,
// sign-out after the device is left alone (off until the admin sets minutes), favourite pages per user, and an offline guard (browser only).
// kv x:sys:idle:<co>        = minutes (0 = off)
// kv x:fav:<co>:<u>         = ["page.html", ...] up to 6
// kv x:nt:<co>              = [{ id, at, t, b, k, href }] newest first, last 200   (copied from the alerts the phone already gets)
// kv x:nt:seen              = { "<source key>": "<last id>" }
// kv x:ntr:<co>:<u>         = ISO time of the last alert this user has read
// D1 sys_act (co, at, by, path, act, info)   who changed what (writes only; ids, never values)
import { load, market, rowsOf } from './corp.js';
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
import { binPut } from './tools.js';
import { growApi } from './grow.js';
const growSearch = async (env, me, q) => (await (await growApi(new Request('https://x/api/x/grow?v=search&q=' + encodeURIComponent(q)), env, me)).json()).hits || [];
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const P = (s, d) => { try { return JSON.parse(s) ?? d; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

let made = false;
async function table(env) {
  if (made) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS sys_act (co TEXT NOT NULL, at INTEGER, "by" TEXT, path TEXT, act TEXT, info TEXT)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS sys_act_at ON sys_act (co, at)').run(); made = true;
}

// ---------- 📝 activity log: called after every write that went through ----------
const SKIP = /^\/api\/(tick|changes|login|logout|me|push|beacon|corprating|x\/(sys|menubadge|crate|creg|cc2\/beat|ccx\/beat)|inbox\/(seen|typing|read|poll|beat))/;
const KEEP = ['act', 'c', 'cid', 'id', 'qid', 'e', 'd', 'k', 'br', 'st', 'side', 'page', 'kind', 'type'];
export async function sysLog(env, me, req, body, status) {
  try {
    const url = new URL(req.url), path = url.pathname.toLowerCase();
    if (!me || status >= 400 || !path.startsWith('/api/') || SKIP.test(path)) return;
    await table(env);
    let b = {}; try { b = body ? JSON.parse(body) : {}; } catch (e) {}
    const info = {}; if (b && typeof b === 'object' && !Array.isArray(b)) for (const k of KEEP) if (b[k] != null && typeof b[k] !== 'object') info[k] = S(b[k], 40);
    const act = S(info.act || req.method, 30); delete info.act;
    const by = S(me.name || me.u, 60), now = Date.now();
    // the same change again within 20 s (autosave) counts once
    const last = await env.DB.prepare('SELECT at FROM sys_act WHERE co=? AND "by"=? AND path=? AND act=? ORDER BY at DESC LIMIT 1').bind(me.co, by, path, act).first();
    const isDel = req.method === 'DELETE' || /del|remove|trash/i.test(act);
    if (!isDel && last && now - last.at < 20e3) return;
    await env.DB.prepare('INSERT INTO sys_act (co, at, "by", path, act, info) VALUES (?, ?, ?, ?, ?, ?)').bind(me.co, now, by, path, act, Object.keys(info).length ? JSON.stringify(info) : null).run();
    if (isDel) await dayCount(env, me.co, 'del');
    // 🔐 users, roles or permissions changed → the admins hear it (once per 10 minutes per person)
    if (!path.startsWith('/api/x/') && /user|role|perm/.test(path)) { await dayCount(env, me.co, 'perm'); const pk = `x:permal:${me.co}:${me.u}`, lp = +(await kvGet(env, pk)) || 0;
      if (now - lp > 10 * 60e3) { await kvPut(env, pk, String(now)); await noteAdmins(env, me.co, { t: '🔐 Users or permissions changed', b: `by ${by} · ${path.replace(/^\/api\//, '')} · ${act}`, k: 'perm', href: 'syslog.html' }); if (PUSH) await PUSH(me.co).catch(() => {}); } }
    if (isDel) { const c = await env.DB.prepare("SELECT COUNT(*) n FROM sys_act WHERE co=? AND \"by\"=? AND at>=? AND (act='DELETE' OR act LIKE '%del%' OR act LIKE '%remove%' OR act LIKE '%trash%')").bind(me.co, by, now - 10 * 60e3).first(); if (c && c.n >= 15) await unusual(env, me.co, by, 'del', c.n); }
    if (Math.random() < 0.01) await env.DB.prepare('DELETE FROM sys_act WHERE at < ?').bind(now - 400 * 864e5).run();
  } catch (e) {}
}

// ---------- 🔔 copy every new alert the admin phones get into one list ----------
const SRC = [['x:corp:alert:', 'corp', 'corpdesk.html'], ['x:cc:callalert:', 'care', 'ccdesk.html'], ['x:health:', 'health', 'health.html'], ['x:desk:am:', 'desk', 'dash.html']];
export async function sysTick(env, push) {
  const now = Date.now(), lt = +(await kvGet(env, 'x:nt:tick')) || 0; if (now - lt < 55e3) return; await kvPut(env, 'x:nt:tick', String(now));
  const seen = P(await kvGet(env, 'x:nt:seen'), {}); let dirty = false; const add = {};
  for (const [pre, k, href] of SRC) {
    const { results } = await env.DB.prepare('SELECT k, v FROM kv WHERE k LIKE ?').bind(pre + '%').all();
    for (const row of results || []) { const co = row.k.slice(pre.length); if (!/^\d{1,12}$/.test(co)) continue;
      const v = P(row.v, {}), L = k === 'desk' ? (v.t ? { id: 'am' + v.d, at: v.at, t: v.t, b: v.b } : null) : v.last;
      if (!L || !L.id || !L.t || seen[row.k] === L.id) continue;
      seen[row.k] = L.id; dirty = true; if (now - Date.parse(L.at || 0) > 864e5) continue;
      (add[co] = add[co] || []).push({ id: k + ':' + L.id, at: L.at || new Date(now).toISOString(), t: S(L.t, 120), b: S(L.b, 600), k, href }); }
  }
  for (const [co, A] of Object.entries(add)) { const key = `x:nt:${co}`, old = P(await kvGet(env, key), []), ids = new Set(old.map((x) => x.id));
    await kvPut(env, key, [...A.filter((x) => !ids.has(x.id)).sort((a, b) => (a.at < b.at ? 1 : -1)), ...old].slice(0, 200)); }
  if (dirty) await kvPut(env, 'x:nt:seen', seen);
  await sysTick2(env, push).catch(() => {});
}
async function sysTick2(env, push) {
  if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM kv WHERE k LIKE 'x:ls:%' AND json_extract(v, '$.at') < ?").bind(Date.now() - 4 * 864e5).run().catch(() => {});
  const today = kwDay(), { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'co:%:users'").all();
  for (const row of results || []) { const co = row.k.split(':')[1]; if (!/^\d{1,12}$/.test(co)) continue;
    // ⏰ late tasks: one reminder a day to whoever has it
    const tk = `x:task:${co}`, T = P(await kvGet(env, tk), []); let ch = false;
    for (const x of T) if (x.st === 'open' && x.due && x.due < today && x.rem !== today) { x.rem = today; ch = true; await noteFor(env, co, x.to, { t: '⏰ Late task', b: `${x.t} — due ${x.due.split('-').reverse().join('/')}`, k: 'task', href: '#tasks' }); }
    if (ch) await kvPut(env, tk, T);
    // 💱 price alerts
    const pk = `x:pa:${co}`, PA = P(await kvGet(env, pk), []);
    if (PA.some((x) => x.on)) { let rows = []; try { rows = rowsOf(await load(env, co), await market(env, co)); } catch (e) {} let c2 = false;
      for (const a of PA) { if (!a.on) continue; const r = rows.find((x) => x.c === a.c), v = r ? r[a.src || 'cost'] : null; if (v == null) continue;
        if (a.op === '>=' ? v >= a.v : v <= a.v) { a.on = false; a.hit = new Date().toISOString(); a.hv = v; c2 = true;
          const msg = { t: `💱 ${a.c} ${a.src || 'cost'} ${a.op === '>=' ? '≥' : '≤'} ${a.v}`, b: `Now ${v} — your price alert`, k: 'price', href: '#prices' };
          await noteFor(env, co, a.u, msg);
          if (a.admin) { const ak = `x:corp:alert:${co}`, st = P(await kvGet(env, ak), { sent: {} }); st.last = { id: 'pa' + Date.now(), at: a.hit, t: msg.t, b: `${msg.b} (${a.n || a.u})` }; await kvPut(env, ak, st); if (push) await push(co).catch(() => {}); } } }
      if (c2) await kvPut(env, pk, PA); }
    await weekly(env, co).catch(() => {});
    await monthlyReview(env, co).catch(() => {});
    await nightly(env, co).catch(() => {});
  }
}

// ---------- shared helpers ----------
const kwNow = (ms = Date.now()) => new Date(ms + 3 * 3600e3);
const kwDay = (ms = Date.now()) => kwNow(ms).toISOString().slice(0, 10);
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
async function users(env, co) { return P(await kvGet(env, `co:${co}:users`), []).filter((u) => u && u.u && u.active !== false).map((u) => ({ u: u.u, name: u.name || u.u, admin: u.role === 'admin' })); }
// a note for one person (tasks, price alerts) / for the admins (the 🔔 list they already have)
export async function noteFor(env, co, u, n) { const k = `x:ntu:${co}:${u}`, L = P(await kvGet(env, k), []); L.unshift({ id: uid('u'), at: new Date().toISOString(), ...n }); await kvPut(env, k, L.slice(0, 100)); }
export async function noteAdmins(env, co, n) { const k = `x:nt:${co}`, L = P(await kvGet(env, k), []); L.unshift({ id: uid('a'), at: new Date().toISOString(), ...n }); await kvPut(env, k, L.slice(0, 200)); }

// ---------- 🔐 sign-in from a new device → the admins get an alert (the first device of a person is only remembered) ----------
const devOf = (ua) => { ua = String(ua || ''); const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Other';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser'; return `${br} · ${os}`; };
export async function sysLogin(env, me, req, push) {
  try { if (!me || !me.u) return; const dev = devOf(req.headers.get('User-Agent')), ip = S(req.headers.get('CF-Connecting-IP'), 45), cc = S(req.headers.get('CF-IPCountry'), 4);
    // ✈ two countries within 6 hours
    if (cc && cc !== 'XX' && cc !== 'T1') { const lk = `x:lc:${me.co}:${me.u}`, lc = P(await kvGet(env, lk), null); await kvPut(env, lk, { cc, at: Date.now() });
      if (lc && lc.cc !== cc && Date.now() - lc.at < 6 * 3600e3) { await dayCount(env, me.co, 'travel'); await noteAdmins(env, me.co, { t: '✈ Sign-in from two countries', b: `${me.name || me.u}: ${lc.cc} then ${cc} within ${Math.max(1, Math.round((Date.now() - lc.at) / 60e3))} minutes`, k: 'lock', href: 'syslog.html#review' }); if (push) await push(me.co).catch(() => {}); } }
    const k = `x:dev:${me.co}:${me.u}`, L = P(await kvGet(env, k), []), now = new Date().toISOString(), old = L.find((x) => x.d === dev);
    if (old) { old.last = now; old.ip = ip; await kvPut(env, k, L); return; }
    L.push({ d: dev, first: now, last: now, ip, cc }); await kvPut(env, k, L.slice(-20));
    if (L.length === 1) return;
    await dayCount(env, me.co, 'newdev');
    await noteAdmins(env, me.co, { t: '🔐 Sign-in from a new device', b: `${me.name || me.u} · ${dev}${cc ? ' · ' + cc : ''}${ip ? ' · ' + ip : ''}`, k: 'login', href: 'syslog.html' });
    if (push) await push(me.co).catch(() => {});
  } catch (e) {}
}

// ---------- 📊 the week in one report (Sunday to Saturday, Kuwait time) ----------
async function weekOf(env, co, from, to) {
  const out = { deals: 0, kwd: 0, msgs: 0, chats: 0, calls: 0, missed: 0 }, y = new Set([kwDay(from).slice(0, 4), kwDay(to - 1).slice(0, 4)]);
  const lists = [P(await kvGet(env, `x:corp:q:${co}`), [])]; for (const yy of y) lists.push(P(await kvGet(env, `x:corp:qa:${co}:${yy}`), [])); const seen = new Set();
  for (const L of lists) for (const q of L) { if (!q || seen.has(q.id) || q.st !== 'accepted') continue; seen.add(q.id); const a = Date.parse(q.stAt || q.at); if (a >= from && a < to) { out.deals++; out.kwd += +q.kwd || 0; } }
  out.kwd = Math.round(out.kwd * 1000) / 1000;
  const one = async (sql, ...b) => (await env.DB.prepare(sql).bind(...b).first().catch(() => null)) || {};
  const m = await one("SELECT COUNT(*) n, COUNT(DISTINCT cid) c FROM ibx_msg WHERE co=? AND dir='in' AND at>=? AND at<?", co, from, to); out.msgs = m.n || 0; out.chats = m.c || 0;
  const c = await one("SELECT COUNT(*) n, SUM(CASE WHEN st IN ('missed','noanswer','no_answer','new') THEN 1 ELSE 0 END) x FROM cc_calls WHERE co=? AND at>=? AND at<? AND COALESCE(test,0)=0", co, from, to); out.calls = c.n || 0; out.missed = c.x || 0;
  return out;
}
const sundayStart = (ms) => { const d = kwNow(ms); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - d.getUTCDay()); return d.getTime() - 3 * 3600e3; };
async function weekly(env, co) {
  const now = Date.now(), k = kwNow(now); if (k.getUTCDay() !== 0 || k.getUTCHours() < 9) return;
  const end = sundayStart(now), start = end - 7 * 864e5, key = `x:wk:${co}`, old = P(await kvGet(env, key), {}); if (old.start === start) return;
  await kvPut(env, key, { start, end, at: new Date().toISOString(), cur: await weekOf(env, co, start, end), prev: await weekOf(env, co, start - 7 * 864e5, start) });
  const w = P(await kvGet(env, key), {}), f = (n) => (+n || 0).toLocaleString('en-US');
  await noteAdmins(env, co, { t: '📊 Weekly report', b: `Corporate ${f(w.cur.deals)} deals · ${f(w.cur.kwd)} KWD | Messages ${f(w.cur.msgs)} from ${f(w.cur.chats)} customers | Calls ${f(w.cur.calls)} (${f(w.cur.missed)} missed)`, k: 'week', href: 'syslog.html?week=1' });
}

// ---------- 🛡 protection ----------
// kv x:sec:<co> = { geo: { on, list: ['KW'], allow: [u] }, hours: { on, from: '07:00', to: '23:00', allow: [u] }, wm: true }
// kv x:lk:<user>  = { n, first, until }   wrong passwords;  kv x:lki:<ip> = { n, first, until }  wrong passwords from one address
const SEC0 = { geo: { on: false, list: ['KW'], allow: [] }, hours: { on: false, from: '07:00', to: '23:00', allow: [] }, wm: true, maxh: 0, panic: null };
export async function secOf(env, co) { const s = P(await kvGet(env, `x:sec:${co}`), {}); return { geo: { ...SEC0.geo, ...(s.geo || {}) }, hours: { ...SEC0.hours, ...(s.hours || {}) }, wm: s.wm !== false, maxh: +s.maxh || 0, panic: s.panic && s.panic.on ? s.panic : null, frozen: s.frozen || {}, ip: { on: false, list: [], who: 'admins', allow: [], ...(s.ip || {}) } }; }
const hm = (ms) => { const d = kwNow(ms); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
// is this person allowed in right now, from where they are? ('' = yes, else the reason)
// 📍 an address matches "1.2.3.4", a start like "10.0.0." or a range like "1.2.3.0/24"
const ip4 = (s) => { const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s); return m ? ((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + +m[4] : null; };
export function ipIn(ip, list) { ip = String(ip || ''); return list.some((r) => { r = String(r).trim(); if (!r) return false; if (r.includes('/')) { const [b, n] = r.split('/'), a = ip4(ip), c = ip4(b), bits = +n; if (a == null || c == null || !(bits >= 0 && bits <= 32)) return false; const mask = bits ? (~0 << (32 - bits)) >>> 0 : 0; return ((a & mask) >>> 0) === ((c & mask) >>> 0); } return /[.:]$/.test(r) ? ip.startsWith(r) : ip === r; }); }
export function secBlock(sec, me, req) {
  if (!me) return '';
  if (sec.frozen && sec.frozen[me.u]) return 'frozen';
  if (sec.ip && sec.ip.on && sec.ip.list.length && (sec.ip.who === 'all' || me.admin) && !(sec.ip.allow || []).includes(me.u) && !ipIn(req.headers.get('CF-Connecting-IP'), sec.ip.list)) return 'ip';
  if (me.admin) return '';
  if (sec.panic) return 'panic';
  if (sec.geo.on && !sec.geo.allow.includes(me.u)) { const cc = String(req.headers.get('CF-IPCountry') || '').toUpperCase(); if (cc && cc !== 'XX' && cc !== 'T1' && !sec.geo.list.includes(cc)) return `geo:${cc}`; }
  if (sec.hours.on && !sec.hours.allow.includes(me.u)) { const n = hm(Date.now()), a = sec.hours.from, b = sec.hours.to, inside = a <= b ? n >= a && n < b : n >= a || n < b; if (!inside) return `hours:${a}-${b}`; }
  return '';
}
export const secMsg = (why) => why === 'frozen' ? 'Your account is frozen by the admin. · حسابك مجمّد من الأدمن.' : why === 'ip' ? 'Sign-in is allowed from the approved networks only. · الدخول مسموح من الشبكات المعتمدة بس.' : why === 'panic' ? 'The system is closed for staff right now by the admin. · السيستم مقفول على الموظفين الحين من الأدمن.' : why === 'maxh' ? 'Your session ended — please sign in again. · انتهت مدة الدخول، ادخل من جديد.' : why.startsWith('geo:') ? `Sign-in is allowed from approved countries only (you are in ${why.slice(4)}). · الدخول مسموح من الدول المعتمدة بس.`
  : `The system is open for staff from ${why.slice(6).replace('-', ' to ')} (Kuwait time). · السيستم مفتوح للموظفين من ${why.slice(6).replace('-', ' لين ')} بتوقيت الكويت.`;
async function coOfUser(env, u) { const { results } = await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE 'co:%:users'").all(); for (const r of results || []) if (P(r.v, []).some((x) => x && String(x.u).toLowerCase() === u)) return r.k.split(':')[1]; return null; }
// before the sign-in goes to the system: refuse while locked
export async function loginGate(env, req, body) {
  const now = Date.now(), ip = S(req.headers.get('CF-Connecting-IP'), 45), b = P(body, {}), u = S(b.u, 80).toLowerCase();
  const L1 = u ? P(await kvGet(env, `x:lk:${u}`), null) : null, L2 = ip ? P(await kvGet(env, `x:lki:${ip}`), null) : null, until = Math.max((L1 && L1.until) || 0, (L2 && L2.until) || 0);
  if (until > now) return new Response(JSON.stringify({ error: `Too many wrong tries. Try again after ${hm(until)} (Kuwait time). · محاولات غلط كثير، جرّب بعد الساعة ${hm(until)}.` }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': String(Math.ceil((until - now) / 1000)) } });
  return null;
}
// after it: count wrong passwords; on success clear them and check the country / hours rules
export async function loginAfter(env, req, body, res, push) {
  const now = Date.now(), ip = S(req.headers.get('CF-Connecting-IP'), 45), b = P(body, {}), u = S(b.u, 80).toLowerCase();
  if (u && (res.status === 400 || res.status === 401 || res.status === 403)) {
    const j = await res.clone().json().catch(() => ({})), txt = JSON.stringify(j).toLowerCase();
    if (!b.code && /two.?step|2fa|otp|"code"|need.?code|verification/.test(txt)) return res;   // asking for the 6-digit code is not a wrong password
    const bump = async (k, max, label) => { const x = P(await kvGet(env, k), null); const y = x && now - x.first < 15 * 60e3 && !(x.until && x.until < now) ? x : { n: 0, first: now }; y.n++; let locked = false; if (y.n >= max) { y.until = now + 15 * 60e3; locked = true; } await kvPut(env, k, y); return locked; };
    const l1 = await bump(`x:lk:${u}`, 5), l2 = ip ? await bump(`x:lki:${ip}`, 20) : false;
    { const co0 = await coOfUser(env, u); if (co0) { await dayCount(env, co0, 'fail'); if (l1 || l2) await dayCount(env, co0, 'lock'); } }
    if (l1 || l2) { const co = await coOfUser(env, u); if (co) { await noteAdmins(env, co, { t: '🚫 Sign-in locked for 15 minutes', b: `${l1 ? 'User ' + u + ': 5 wrong passwords' : '20 wrong passwords from one address'} · ${S(req.headers.get('CF-IPCountry'), 4)} · ${ip}`, k: 'lock', href: 'syslog.html' }); if (push) await push(co).catch(() => {}); } }
    return res;
  }
  if (res.status >= 400) return res;
  if (u) await env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:lk:${u}`).run().catch(() => {});
  const j = await res.clone().json().catch(() => null); if (!j || !j.me) return res;
  const co = String(j.co || '1001'), me = { u: j.me.u, admin: j.me.role === 'admin', co, name: j.me.name }, why = secBlock(await secOf(env, co), me, req);
  if (b.p) { const wk = `x:weak:${co}`, W = P(await kvGet(env, wk), {}), isW = weakPw(b.p, b.u); if (isW !== !!W[me.u]) { if (isW) W[me.u] = new Date().toISOString(); else delete W[me.u]; await kvPut(env, wk, W); } }
  if (!why) await sessStart(env, typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('Set-Cookie') || ''], co, me.u).catch(() => {});
  if (!why) return res;
  // not allowed now: end the new session at once and say why
  const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('Set-Cookie') || ''];
  return { why, me, cookie: sc.map((x) => String(x).split(';')[0]).filter((x) => x.includes('=')).join('; '), resp: new Response(JSON.stringify({ error: secMsg(why) }), { status: 403, headers: { 'Content-Type': 'application/json' } }) };
}
// 🔑 weak password check at sign-in (only the result is kept, never the password)
const COMMON = new Set(['123456', '1234567', '12345678', '123456789', '1234567890', 'password', 'password1', 'qwerty', 'qwerty123', '111111', '000000', 'abc123', 'admin', 'admin123', 'welcome', 'kuwait', 'kuwait123', 'iloveyou', '112233', '123123', 'aa123456', 'pass1234', 'p@ssw0rd', 'passw0rd']);
export function weakPw(p, u) { p = String(p || ''); const l = p.toLowerCase(), uu = String(u || '').toLowerCase();
  if (p.length < 8 || COMMON.has(l) || /^\d+$/.test(p) || new Set(l).size < 4 || (uu.length >= 3 && l.includes(uu))) return true;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length; return kinds < 2; }
// ⏳ how long this browser has been signed in (from the sign-in cookies, kept only as a hash)
async function hashOf(s) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); return [...h.slice(0, 16)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
const pick = (cookie, names) => names.map((n) => { const m = new RegExp('(?:^|;\\s*)' + n.replace(/[^A-Za-z0-9_-]/g, '') + '=([^;]*)').exec(cookie || ''); return m ? n + '=' + m[1] : ''; }).filter(Boolean).join('; ');
async function sessStart(env, setCookies, co, u) {
  const pairs = setCookies.map((x) => String(x).split(';')[0]).filter((x) => x.includes('=') && !/=\s*$/.test(x)); if (!pairs.length) return;
  const names = pairs.map((x) => x.split('=')[0].trim()); await kvPut(env, 'x:sys:ckn', names); await kvPut(env, `x:ls:${await hashOf(pairs.join('; '))}`, { at: Date.now(), co, u });
}
async function sessAge(env, req, co, u) {
  const names = P(await kvGet(env, 'x:sys:ckn'), []); if (!names.length) return 0; const s = pick(req.headers.get('Cookie'), names); if (!s) return 0;
  const k = `x:ls:${await hashOf(s)}`, x = P(await kvGet(env, k), null); if (x) return Date.now() - x.at;
  await kvPut(env, k, { at: Date.now(), co, u }); return 0;   // signed in before this was on: count from now
}
// 🚨 many deletes or downloads in a short time → one alert an hour per person
async function unusual(env, co, who, kind, n) {
  const k = `x:unu:${co}:${who}:${kind}`, last = +(await kvGet(env, k)) || 0; if (Date.now() - last < 3600e3) return; await kvPut(env, k, String(Date.now()));
  await noteAdmins(env, co, { t: '🚨 Unusual activity', b: `${who}: ${n} ${kind === 'del' ? 'deletes' : 'downloads'} in 10 minutes`, k: 'lock', href: 'syslog.html' }); if (PUSH) await PUSH(co).catch(() => {});
}
let PUSH = null; export const setPush = (f) => { PUSH = f; };
// 🔗 public links (company registration, quotes, ratings, schedule links): many wrong links from one address → that address waits an hour
export const PUBLIC = /^\/(api\/x\/(creg|crate|creg-logo|sched-mb|sched|sched-card|sched-brand|sched-logo)\/|api\/corprating$|cr\/|c\/|q\/|s\/|sched\/|me\/|me-card\.jpg$|r\/|van\/[a-z2-9]{16}$|t\/|qs\/|k\/[a-z2-9]{16}$|b\/[a-z2-9]{16}$|b\/sw\.js$|api\/x\/gpub\/)/;
export async function pubGate(env, req) { const ip = S(req.headers.get('CF-Connecting-IP'), 45); if (!ip) return null; const x = P(await kvGet(env, `x:pbl:${ip}`), null);
  return x && x.until > Date.now() ? new Response(JSON.stringify({ error: 'Too many wrong links. Try again later. · روابط غلط كثير، جرّب بعدين.' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' } }) : null; }
export async function pubMiss(env, req, path) {
  const ip = S(req.headers.get('CF-Connecting-IP'), 45); if (!ip) return; const k = `x:pbl:${ip}`, now = Date.now(), x0 = P(await kvGet(env, k), null), x = x0 && now - x0.first < 10 * 60e3 ? x0 : { n: 0, first: now }; x.n++;
  if (x.n === 30) { const { results: R0 } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'co:%:users'").all(); for (const r of R0 || []) await dayCount(env, r.k.split(':')[1], 'links', 30); }
  if (x.n >= 30 && !x.until) { x.until = now + 3600e3; const { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'co:%:users'").all();
    for (const r of results || []) { const co = r.k.split(':')[1]; await noteAdmins(env, co, { t: '🔗 Someone is guessing company links', b: `${x.n} wrong links in 10 minutes · ${S(req.headers.get('CF-IPCountry'), 4)} · ${ip} — blocked for an hour`, k: 'lock', href: 'syslog.html' }); if (PUSH) await PUSH(co).catch(() => {}); } }
  await kvPut(env, k, x);
}
// 📋 every account: role, pages, last seen, devices, weak password
async function reviewOf(env, co) {
  const FR = (await secOf(env, co)).frozen, U = P(await kvGet(env, `co:${co}:users`), []), W = P(await kvGet(env, `x:weak:${co}`), {}), ON = P(await kvGet(env, `x:on:${co}`), {}), now = Date.now();
  const rows = []; for (const u of U) { if (!u || !u.u) continue; const D = P(await kvGet(env, `x:dev:${co}:${u.u}`), []), seen = [(u.last && Date.parse(u.last)) || 0, (ON[u.u] && ON[u.u].at) || 0, ...D.map((d) => Date.parse(d.last) || 0)].reduce((a, b) => Math.max(a, b), 0);
    rows.push({ u: u.u, name: u.name || u.u, role: u.role || '', active: u.active !== false, pages: Array.isArray(u.pages) ? u.pages.length : null, seen: seen || null, idle: seen ? Math.floor((now - seen) / 864e5) : null, devices: D.length, weak: !!W[u.u], frozen: FR[u.u] || null }); }
  return { rows: rows.sort((a, b) => (b.idle ?? 9999) - (a.idle ?? 9999)) };
}
async function monthlyReview(env, co) { const k = kwNow(); if (k.getUTCDate() !== 1 || k.getUTCHours() < 9) return; const mk = `x:rev:${co}`, m = k.toISOString().slice(0, 7); if ((await kvGet(env, mk)) === m) return; await kvPut(env, mk, m);
  const R2 = (await reviewOf(env, co)).rows.filter((x) => x.active), old = R2.filter((x) => x.idle == null || x.idle >= 30), weak = R2.filter((x) => x.weak);
  await noteAdmins(env, co, { t: '📋 Monthly account review', b: `${R2.length} active accounts · ${old.length} not seen for 30+ days${old.length ? ': ' + old.slice(0, 8).map((x) => x.name).join(', ') : ''} · ${weak.length} weak passwords${weak.length ? ': ' + weak.slice(0, 8).map((x) => x.name).join(', ') : ''}`, k: 'review', href: 'syslog.html#review' }); }
// 🌙 today's security counts, for the summary at 10 PM
export async function dayCount(env, co, key, n = 1) { if (!co) return; const k = `x:sday:${co}:${kwDay()}`, x = P(await kvGet(env, k), {}); x[key] = (x[key] || 0) + n; await kvPut(env, k, x); }
async function nightly(env, co) {
  const k = kwNow(); if (k.getUTCHours() < 22) return; const d = kwDay(), mk = `x:snt:${co}`; if ((await kvGet(env, mk)) === d) return; await kvPut(env, mk, d);
  const x = P(await kvGet(env, `x:sday:${co}:${d}`), {}), L = [['fail', 'wrong passwords'], ['lock', 'sign-in locks'], ['refused', 'sign-ins refused'], ['newdev', 'new devices'], ['travel', 'two-country sign-ins'], ['perm', 'permission changes'], ['dl', 'downloads'], ['del', 'deletes'], ['links', 'wrong company links']];
  const parts = L.filter(([kk]) => x[kk]).map(([kk, l]) => `${x[kk]} ${l}`), loud = (x.lock || 0) + (x.refused || 0) + (x.travel || 0) > 0 || (x.fail || 0) >= 10;
  await noteAdmins(env, co, { t: loud ? '🌙 Security today — needs a look' : '🌙 Security today', b: parts.length ? parts.join(' · ') : 'All quiet: nothing unusual today.', k: 'night', href: 'syslog.html' });
  if (loud && PUSH) await PUSH(co).catch(() => {});
  if (Math.random() < 0.2) await env.DB.prepare("DELETE FROM kv WHERE k LIKE ? AND k < ?").bind(`x:sday:${co}:%`, `x:sday:${co}:${kwDay(Date.now() - 40 * 864e5)}`).run().catch(() => {});
}
// 🧪 a score out of 100, with what to do for each missing point
async function scoreOf(env, co) {
  const sec = await secOf(env, co), rv = (await reviewOf(env, co)).rows.filter((x) => x.active), idle = +(await kvGet(env, `x:sys:idle:${co}`)) || 0;
  const weak = rv.filter((x) => x.weak).length, old = rv.filter((x) => x.idle == null || x.idle >= 30).length, admins = rv.filter((x) => x.role === 'admin').length;
  const items = [
    [sec.geo.on, 10, 'Approved countries are on', 'Turn on sign-in from approved countries (🌍)', 'الدول المعتمدة شغّالة', 'شغّل الدخول من الدول المعتمدة (🌍)'],
    [sec.ip.on, 10, 'Approved networks are on', 'Limit admin sign-in to the office networks (📍)', 'الشبكات المعتمدة شغّالة', 'خلّ دخول الأدمن من شبكات المكتب بس (📍)'],
    [sec.maxh > 0, 10, `Sign in again every ${sec.maxh} h`, 'Ask for a new sign-in every 12 hours (⏳)', `إعادة الدخول كل ${sec.maxh} ساعة`, 'خلّ إعادة الدخول كل 12 ساعة (⏳)'],
    [idle > 0, 10, `Sign-out after ${idle} idle minutes`, 'Sign out devices left alone, e.g. 30 minutes (🔒)', `خروج بعد ${idle} دقيقة بدون حركة`, 'شغّل الخروج التلقائي، مثلاً 30 دقيقة (🔒)'],
    [sec.hours.on, 10, 'Staff hours are on', 'Set the staff sign-in hours (🕘)', 'ساعات الموظفين شغّالة', 'حدد ساعات دخول الموظفين (🕘)'],
    [weak === 0, 20, 'No weak passwords', `${weak} weak password${weak === 1 ? '' : 's'} — ask them to change`, 'ما فيه كلمات مرور ضعيفة', `${weak} كلمة مرور ضعيفة — اطلب منهم يغيّرونها`],
    [old === 0, 15, 'Every account is in use', `${old} account${old === 1 ? '' : 's'} not used for 30+ days — stop them`, 'كل الحسابات مستخدمة', `${old} حساب ما انستخدم من 30 يوم أو أكثر — وقّفه`],
    [admins <= 2, 15, `${admins} admin account${admins === 1 ? '' : 's'}`, `${admins} admin accounts — keep 2 or fewer`, `${admins} حساب أدمن`, `${admins} حسابات أدمن — خلّها 2 أو أقل`]];
  return { score: items.reduce((s, x) => s + (x[0] ? x[1] : 0), 0), items: items.map(([ok, pts, en, fixEn, ar, fixAr]) => ({ ok: !!ok, pts, en: ok ? en : fixEn, ar: ok ? ar : fixAr })) };
}
// 📥 a file downloaded from the system → the admins hear who and what
export async function noteDownload(env, me, path, res) {
  try { if (!me) return; const cd = res.headers.get('Content-Disposition') || '', m = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd), name = m ? decodeURIComponent(m[1]).slice(0, 80) : path.split('/').pop();
    { const ck = `x:dlc:${me.co}:${me.u}`, L = P(await kvGet(env, ck), []).filter((x) => Date.now() - x < 10 * 60e3); L.push(Date.now()); await kvPut(env, ck, L); if (L.length >= 5) await unusual(env, me.co, me.name || me.u, 'dl', L.length); }
    const k = `x:dl:${me.co}:${me.u}:${name}`, last = +(await kvGet(env, k)) || 0; if (Date.now() - last < 10 * 60e3) return; await kvPut(env, k, String(Date.now()));
    await dayCount(env, me.co, 'dl');
    await noteAdmins(env, me.co, { t: '📥 File downloaded', b: `${me.name || me.u} · ${name}`, k: 'dl', href: 'syslog.html' }); } catch (e) {}
}

// ---------- the API ----------
const may = (me, p) => me.admin || (me.pages || []).includes(p);
export async function sysApi(req, env, me, url, corpSee) {
  const co = me.co, sub = url.pathname.toLowerCase().replace(/^\/api\/x\/sys\/?/, '');
  const fk = `x:fav:${co}:${me.u}`;
  if (sub === 'cfg' && req.method === 'GET') {
    const SEC = await secOf(env, co); let OUT = secBlock(SEC, me, req); if (!OUT && SEC.maxh && (await sessAge(env, req, co, me.u)) > SEC.maxh * 3600e3) OUT = 'maxh';
    const WEAK = P(await kvGet(env, `x:weak:${co}`), {});
    const r = (await kvGet(env, `x:ntr:${co}:${me.u}`)) || '', L = [...P(await kvGet(env, `x:ntu:${co}:${me.u}`), []), ...(me.admin ? P(await kvGet(env, `x:nt:${co}`), []) : [])];
    const unread = L.filter((x) => x.at > r).length, tasks = P(await kvGet(env, `x:task:${co}`), []).filter((x) => x.to === me.u && x.st === 'open').length;
    return J({ idle: +(await kvGet(env, `x:sys:idle:${co}`)) || 0, fav: P(await kvGet(env, fk), []), admin: !!me.admin, unread, tasks, out: OUT, outMsg: OUT ? secMsg(OUT) : '', wm: '', weak: !!WEAK[me.u] });
  }
  const b = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  if (sub === 'fav' && req.method === 'POST') { const L = [...new Set((Array.isArray(b.fav) ? b.fav : []).map((x) => S(x, 60)).filter((x) => /^[a-z0-9_-]+\.html$/i.test(x)))].slice(0, 6); await kvPut(env, fk, L); return J({ ok: true, fav: L }); }
  if (sub === 'idle' && req.method === 'POST') { if (!me.admin) return J({ error: 'Admins only' }, 403); const m = Math.max(0, Math.min(480, Math.round(+b.min || 0))); await kvPut(env, `x:sys:idle:${co}`, String(m)); return J({ ok: true, idle: m }); }
  if (sub === 'notes') {
    const rk = `x:ntr:${co}:${me.u}`;
    if (req.method === 'POST') { await kvPut(env, rk, new Date().toISOString()); return J({ ok: true }); }
    const L = [...P(await kvGet(env, `x:ntu:${co}:${me.u}`), []), ...(me.admin ? P(await kvGet(env, `x:nt:${co}`), []) : [])].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 60);
    return J({ read: (await kvGet(env, rk)) || '', list: L });
  }
  // 👥 who is in the system now: every open page says so once a minute
  if (sub === 'beat' && req.method === 'POST') {
    const k = `x:on:${co}`, M = P(await kvGet(env, k), {}), now = Date.now(), o = M[me.u];
    M[me.u] = { n: S(me.name || me.u, 60), page: S(b.page, 60), mob: !!b.mob, at: now, since: o && now - o.at < 5 * 60e3 ? o.since : now };
    for (const [u, x] of Object.entries(M)) if (now - x.at > 30 * 60e3) delete M[u];
    await kvPut(env, k, M); return J({ ok: true });
  }
  if (sub === 'online') { if (!me.admin) return J({ error: 'Admins only' }, 403); const M = P(await kvGet(env, `x:on:${co}`), {}), now = Date.now();
    return J({ now, list: Object.entries(M).map(([u, x]) => ({ u, ...x, live: now - x.at < 3 * 60e3 })).sort((a, b) => b.at - a.at) }); }
  // ✅ tasks
  if (sub === 'tasks') {
    const k = `x:task:${co}`, T = P(await kvGet(env, k), []);
    if (req.method === 'GET') return J({ admin: !!me.admin, me: me.u, people: me.admin ? await users(env, co) : [], list: (me.admin ? T : T.filter((x) => x.to === me.u)).slice(0, 200) });
    if (b.act === 'add') { if (!me.admin) return J({ error: 'Admins only' }, 403); const P2 = await users(env, co), who = P2.find((x) => x.u === S(b.to, 60)); const tt = S(b.t, 160);
      if (!who || !tt) return J({ error: 'Write the task and pick who' }, 400); const due = /^\d{4}-\d{2}-\d{2}$/.test(String(b.due || '')) ? b.due : '';
      const x = { id: uid('t'), t: tt, note: S(b.note, 500), to: who.u, toN: who.name, by: S(me.name || me.u, 60), at: new Date().toISOString(), due, st: 'open' }; T.unshift(x); await kvPut(env, k, T.slice(0, 500));
      await noteFor(env, co, who.u, { t: '✅ New task', b: `${tt}${due ? ' — due ' + due.split('-').reverse().join('/') : ''} (from ${x.by})`, k: 'task', href: '#tasks' }); return J({ ok: true }); }
    const x = T.find((y) => y.id === S(b.id, 40)); if (!x) return J({ error: 'Not found' }, 404);
    if (b.act === 'done') { if (!me.admin && x.to !== me.u) return J({ error: 'Not your task' }, 403); x.st = 'done'; x.doneAt = new Date().toISOString(); x.doneNote = S(b.note, 300); x.doneBy = S(me.name || me.u, 60); await kvPut(env, k, T);
      if (x.to === me.u) await noteAdmins(env, co, { t: '✅ Task done', b: `${x.t} — ${x.doneBy}${x.doneNote ? ': ' + x.doneNote : ''}`, k: 'task', href: '#tasks' }); return J({ ok: true }); }
    if (!me.admin) return J({ error: 'Admins only' }, 403);
    if (b.act === 'reopen') { x.st = 'open'; delete x.doneAt; delete x.rem; await kvPut(env, k, T); return J({ ok: true }); }
    if (b.act === 'del') { await binPut(env, co, me, 'task', `Task: ${x.t}`, { lists: [{ k, item: x }] }); await kvPut(env, k, T.filter((y) => y !== x)); return J({ ok: true }); }
    return J({ error: 'Unknown action' }, 400);
  }
  // 💱 price alerts (corporate cost / sell / buy)
  if (sub === 'prices') {
    const k = `x:pa:${co}`, PA = P(await kvGet(env, k), []);
    if (req.method === 'GET') { let rows = []; try { rows = rowsOf(await load(env, co), await market(env, co)).filter((r) => r.on); } catch (e) {}
      return J({ list: PA.filter((x) => x.u === me.u), now: rows.map((r) => ({ c: r.c, cost: r.cost, sell: r.sell, buy: r.buy })) }); }
    if (b.act === 'add') { const c = S(b.c, 3).toUpperCase(), v = +b.v, src = ['cost', 'sell', 'buy'].includes(b.src) ? b.src : 'cost';
      if (!/^[A-Z]{3}$/.test(c) || !(v > 0)) return J({ error: 'Pick the currency and the price' }, 400); if (PA.filter((x) => x.u === me.u).length >= 10) return J({ error: 'Up to 10 alerts' }, 400);
      PA.push({ id: uid('p'), u: me.u, n: S(me.name || me.u, 60), admin: !!me.admin, c, src, op: b.op === '<=' ? '<=' : '>=', v, on: true, at: new Date().toISOString() }); await kvPut(env, k, PA); return J({ ok: true }); }
    const x = PA.find((y) => y.id === S(b.id, 40) && y.u === me.u); if (!x) return J({ error: 'Not found' }, 404);
    if (b.act === 'del') { await kvPut(env, k, PA.filter((y) => y !== x)); return J({ ok: true }); }
    if (b.act === 'on') { x.on = true; delete x.hit; await kvPut(env, k, PA); return J({ ok: true }); }
    return J({ error: 'Unknown action' }, 400);
  }
  if (sub === 'sec') { if (!me.admin) return J({ error: 'Admins only' }, 403);
    if (req.method === 'GET') return J({ sec: await secOf(env, co), people: await users(env, co), now: hm(Date.now()), ip: S(req.headers.get('CF-Connecting-IP'), 45) });
    const s = b.sec || {}, U = new Set((await users(env, co)).map((x) => x.u)), time = (v, d) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? v : d);
    const out = { geo: { on: !!(s.geo && s.geo.on), list: [...new Set(((s.geo && s.geo.list) || []).map((x) => String(x || '').trim().toUpperCase()).filter((x) => /^[A-Z]{2}$/.test(x)))].slice(0, 30), allow: ((s.geo && s.geo.allow) || []).filter((x) => U.has(x)) },
      hours: { on: !!(s.hours && s.hours.on), from: time(s.hours && s.hours.from, '07:00'), to: time(s.hours && s.hours.to, '23:00'), allow: ((s.hours && s.hours.allow) || []).filter((x) => U.has(x)) }, wm: s.wm !== false,
      maxh: Math.max(0, Math.min(72, Math.round(+s.maxh || 0))), panic: (await secOf(env, co)).panic, frozen: (await secOf(env, co)).frozen,
      ip: { on: !!(s.ip && s.ip.on), who: s.ip && s.ip.who === 'all' ? 'all' : 'admins', list: [...new Set(((s.ip && s.ip.list) || []).map((x) => String(x || '').trim()).filter((x) => /^[0-9a-fA-F.:/]{3,45}$/.test(x)))].slice(0, 40), allow: ((s.ip && s.ip.allow) || []).filter((x) => U.has(x)) } };
    const myIp = S(req.headers.get('CF-Connecting-IP'), 45);
    if (out.ip.on && !out.ip.list.length) return J({ error: 'Add at least one network address' }, 400);
    if (out.ip.on && !out.ip.allow.includes(me.u) && !ipIn(myIp, out.ip.list)) return J({ error: `Your own address (${myIp}) is not in the list — you would lock yourself out. Add it first.` }, 400);
    if (out.geo.on && !out.geo.list.length) return J({ error: 'Add at least one country code, like KW' }, 400);
    await kvPut(env, `x:sec:${co}`, out); return J({ ok: true, sec: out }); }
  if (sub === 'panic' && req.method === 'POST') { if (!me.admin) return J({ error: 'Admins only' }, 403); const s = P(await kvGet(env, `x:sec:${co}`), {});
    s.panic = b.on ? { on: true, by: S(me.name || me.u, 60), at: new Date().toISOString() } : null; await kvPut(env, `x:sec:${co}`, s);
    await noteAdmins(env, co, { t: b.on ? '🧯 Emergency lock ON — staff signed out' : '🧯 Emergency lock OFF', b: `by ${me.name || me.u}`, k: 'lock', href: 'syslog.html' }); return J({ ok: true, panic: s.panic }); }
  if (sub === 'freeze' && req.method === 'POST') { if (!me.admin) return J({ error: 'Admins only' }, 403); const u = S(b.u, 80); if (!u || u === me.u) return J({ error: 'You cannot freeze yourself' }, 400);
    const s = P(await kvGet(env, `x:sec:${co}`), {}); s.frozen = s.frozen || {}; const who = (await users(env, co)).find((x) => x.u === u); if (!who) return J({ error: 'Not found' }, 404);
    if (b.on) s.frozen[u] = { by: S(me.name || me.u, 60), at: new Date().toISOString() }; else delete s.frozen[u]; await kvPut(env, `x:sec:${co}`, s);
    await noteAdmins(env, co, { t: b.on ? '🧊 Account frozen' : '🧊 Account unfrozen', b: `${who.name} — by ${me.name || me.u}`, k: 'lock', href: 'syslog.html#review' }); return J({ ok: true }); }
  if (sub === 'score') { if (!me.admin) return J({ error: 'Admins only' }, 403); return J(await scoreOf(env, co)); }
  if (sub === 'review') { if (!me.admin) return J({ error: 'Admins only' }, 403); return J(await reviewOf(env, co)); }
  if (sub === 'devices') { if (!me.admin) return J({ error: 'Admins only' }, 403);
    if (req.method === 'POST') { const k = `x:dev:${co}:${S(b.u, 80)}`, L = P(await kvGet(env, k), []); await kvPut(env, k, L.filter((x) => x.d !== S(b.d, 80))); return J({ ok: true }); }
    const { results } = await env.DB.prepare('SELECT k, v FROM kv WHERE k LIKE ?').bind(`x:dev:${co}:%`).all(), names = Object.fromEntries((await users(env, co)).map((x) => [x.u, x.name]));
    return J({ list: (results || []).map((r) => { const u = r.k.slice(`x:dev:${co}:`.length); return { u, name: names[u] || u, devices: P(r.v, []).sort((a, b2) => (a.last < b2.last ? 1 : -1)) }; }).filter((x) => x.devices.length).sort((a, b2) => (a.devices[0].last < b2.devices[0].last ? 1 : -1)) }); }
  if (sub === 'week') { if (!me.admin) return J({ error: 'Admins only' }, 403); return J(P(await kvGet(env, `x:wk:${co}`), {})); }
  if (sub === 'search') {
    const q = S(url.searchParams.get('q'), 40).toLowerCase(); if (q.length < 2) return J({ hits: [] });
    const hits = [], has = (s) => String(s || '').toLowerCase().includes(q);
    if (corpSee) {
      for (const x of P(await kvGet(env, `x:corp:regs:${co}`), [])) if (has(x.name) || has(x.cr) || has(x.id)) hits.push({ k: 'company', t: x.name || x.id, s: x.st || '', href: `corpreg.html?id=${encodeURIComponent(x.id)}` });
      const qn = q.replace(/^#/, '');
      for (const x of P(await kvGet(env, `x:corp:q:${co}`), [])) if (String(x.g || x.id).toLowerCase() === qn || String(x.id).toLowerCase() === qn) hits.push({ k: 'quote', t: `${String(x.g || x.id).toUpperCase()} · ${x.company || ''}`, s: `${x.c} ${(+x.amt || 0).toLocaleString('en-US')} · ${x.st}`, href: 'corpposts.html' });
    }
    if (me.admin || (me.perms || []).includes('hr') || may(me, 'staffinfo') || may(me, 'team')) {
      const { results } = await env.DB.prepare('SELECT name, code, br, job FROM stf_emp WHERE co=? AND act=1 AND (lower(name) LIKE ? OR code = ?) LIMIT 12').bind(co, '%' + q + '%', q).all().catch(() => ({ results: [] }));
      for (const e of results || []) hits.push({ k: 'staff', t: e.name, s: [e.code, e.job].filter(Boolean).join(' · '), href: `staffinfo.html?q=${encodeURIComponent(e.name)}` });
    }
    try { const g = await growSearch(env, me, q); hits.push(...g); } catch (e) {}
    return J({ hits: hits.slice(0, 30) });
  }
  if (sub === 'log') {
    if (!me.admin) return J({ error: 'Admins only' }, 403); await table(env);
    const day = (s, end) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - 3 * 3600e3 + (end ? 864e5 : 0) : null; };
    const lo = day(url.searchParams.get('from')) ?? Date.now() - 7 * 864e5, hi = day(url.searchParams.get('to'), true) ?? Date.now() + 60e3, by = S(url.searchParams.get('by'), 60);
    const { results } = await env.DB.prepare(`SELECT at, "by", path, act, info FROM sys_act WHERE co=? AND at>=? AND at<? ${by ? 'AND "by"=?' : ''} ORDER BY at DESC LIMIT 1000`).bind(...[co, lo, hi, ...(by ? [by] : [])]).all();
    const ppl = await env.DB.prepare('SELECT DISTINCT "by" FROM sys_act WHERE co=? AND at>=? ORDER BY "by"').bind(co, Date.now() - 90 * 864e5).all();
    return J({ rows: results || [], people: (ppl.results || []).map((x) => x.by) });
  }
  return J({ error: 'Not found' }, 404);
}
