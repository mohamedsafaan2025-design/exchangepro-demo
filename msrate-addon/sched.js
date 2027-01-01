/* 📅 Daily schedule — each branch fills its staff's hours for a day from the schedule link (no sign-in);
   the system shows every branch together on Team → Daily schedule, where HR can also edit.
   One private link for all branches: the branch is picked from a list and opened with its 4-digit PIN.
   Data: table stf_sched (one row per employee per day); in kv: the link token, and each branch's PIN.
   Anyone on leave that day (hr_leave approved, or "On leave" from the Staff list) is shown as leave and can't be given hours. */

const spanM = (s, e) => { const a = +s.slice(0, 2) * 60 + +s.slice(3); let b = +e.slice(0, 2) * 60 + +e.slice(3); if (b <= a) b += 1440; return b - a; };
export const SHIFTS = [
  { id: 'm', en: 'Morning', ar: 'صباحي', s: '08:00', t: '16:00' },
  { id: 'e', en: 'Evening', ar: 'مسائي', s: '14:00', t: '22:00' },
];

// 🏪 per-branch settings (x:sched:brcfg:<co> → { <br>: { open, close, min, shifts: [{ id, en, ar, s, t }] } })
const isHM = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
async function brCfgAll(env, co) { try { return JSON.parse((await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(`x:sched:brcfg:${co}`).first())?.v || '{}') || {}; } catch (e) { return {}; } }
const shiftsOf = (cfg) => (cfg && Array.isArray(cfg.shifts) && cfg.shifts.length ? cfg.shifts : SHIFTS);
function cleanCfg(x) {
  const o = {}; if (!x || typeof x !== 'object') return o;
  if (isHM(x.open)) o.open = x.open; if (isHM(x.close) || x.close === '00:00') o.close = x.close;
  const m = parseInt(x.min, 10); if (m >= 1 && m <= 20) o.min = m;
  { const la = parseFloat(x.lat), ln = parseFloat(x.lng); if (Number.isFinite(la) && Number.isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180 && (la || ln)) { o.lat = Math.round(la * 1e5) / 1e5; o.lng = Math.round(ln * 1e5) / 1e5; } }
  if (Array.isArray(x.shifts)) { const L = x.shifts.slice(0, 6).filter((s) => s && isHM(s.s) && (isHM(s.t) || s.t === '00:00')).map((s, i) => ({ id: 'b' + i, en: String(s.en || s.ar || 'Shift ' + (i + 1)).slice(0, 20), ar: String(s.ar || s.en || 'شفت ' + (i + 1)).slice(0, 20), s: s.s, t: s.t })); if (L.length) o.shifts = L; }
  return o;
}

const kwDay = (ms = Date.now()) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const str = (v, n) => String(v ?? '').trim().slice(0, n);
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
function token(n = 18) { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map((b) => 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 57]).join(''); }

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.batch([env.DB.prepare(`CREATE TABLE IF NOT EXISTS stf_sched (co TEXT NOT NULL, d TEXT NOT NULL, e TEXT NOT NULL, br TEXT, s TEXT, t TEXT, off INTEGER DEFAULT 0, n TEXT, "by" TEXT, at INTEGER, PRIMARY KEY (co, d, e))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS stf_sched_br ON stf_sched (co, br, d)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS stf_sched_log (co TEXT NOT NULL, d TEXT NOT NULL, e TEXT NOT NULL, old TEXT, new TEXT, "by" TEXT, at INTEGER)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS stf_sched_log_e ON stf_sched_log (co, e, d)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS stf_audit (co TEXT NOT NULL, at INTEGER, "by" TEXT, k TEXT, e TEXT, what TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS stf_audit_at ON stf_audit (co, at)`)]);
  // second period for split shifts (added later): add the columns only when they are missing
  const have = new Set((await env.DB.prepare(`SELECT name FROM pragma_table_info('stf_sched')`).all()).results.map((x) => x.name));
  for (const c of ['s2', 't2']) if (!have.has(c)) { try { await env.DB.prepare(`ALTER TABLE stf_sched ADD COLUMN ${c} TEXT`).run(); } catch (e) {} }
  ready = true;
}

async function branches(env, co) {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(`co:${co}:branches`).first();
  try { return JSON.parse(r?.v || '[]').filter((b) => b && b.id).map((b) => ({ id: b.id, name: b.name })); } catch (e) { return []; }
}

// the day's sheet: staff (one branch or all), who is on leave, and the saved hours
// 🎉 public holidays (x:sched:hol:<co> → { 'YYYY-MM-DD': name }): staff still work; working one earns a day in lieu
async function holidays(env, co) { try { return JSON.parse((await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(`x:sched:hol:${co}`).first())?.v || '{}') || {}; } catch (e) { return {}; } }
// 0 = Sunday … 5 = Friday, 6 = Saturday
const dow = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
async function day(env, co, d, br) {
  await ensure(env);
  const [emps, lv, rows] = await Promise.all([
    env.DB.prepare(`SELECT e.id, e.code, e.name, e.br, e.job, e.wo, e.hrs, p.v prof FROM stf_emp e LEFT JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1 ${br ? 'AND e.br=?' : ''} ORDER BY e.ord, e.name`).bind(...(br ? [co, br] : [co])).all(),
    env.DB.prepare(`SELECT e, k, d1, d2 FROM hr_leave WHERE co=? AND st='ok' AND d1 <= ? AND d2 >= ?`).bind(co, d, d).all(),
    env.DB.prepare(`SELECT e, br, s, t, s2, t2, off, n, "by", at FROM stf_sched WHERE co=? AND d=?`).bind(co, d).all(),
  ]);
  const hol = (await holidays(env, co))[d] || '';
  const leave = {}; for (const l of lv.results) leave[l.e] = { k: l.k, d1: l.d1, d2: l.d2 };
  // 🌴 approved leave plan: on leave that day unless the branch already gave them hours ("work anyway")
  // 🔁 moved to this branch in the last 7 days: "new from …"
  const [PLAN, mv] = await Promise.all([lpApproved(env, co),
    env.DB.prepare("SELECT e, a, at FROM stf_hist WHERE co=? AND k='transfer' AND at >= ? ORDER BY at").bind(co, Date.parse(d + 'T00:00:00+03:00') - 7 * 864e5).all().then((r) => r.results).catch(() => [])]);
  const newFrom = {}; for (const h of mv) if (h.at <= Date.parse(d + 'T23:59:59+03:00')) newFrom[h.e] = { br: h.a || '', d: new Date(h.at + 3 * 3600e3).toISOString().slice(0, 10) };
  const saved = {}, where = {}; for (const r of rows.results) { saved[r.e] = { s: r.s || '', t: r.t || '', s2: r.s2 || '', t2: r.t2 || '', off: r.off ? 1 : 0, n: r.n || '', by: r.by || '', at: r.at || 0 }; where[r.e] = r.br || ''; }
  // 🔁 lent for the day: someone from another branch working here (guest), or one of ours working elsewhere (at)
  const home = new Set(emps.results.map((e) => e.id)), guestIds = br ? rows.results.filter((r) => r.br === br && !home.has(r.e)).map((r) => r.e) : [];
  const guests = guestIds.length ? (await env.DB.prepare(`SELECT e.id, e.code, e.name, e.br, e.job, e.wo, e.hrs, p.v prof FROM stf_emp e LEFT JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1 AND e.id IN (${guestIds.map(() => '?').join(',')})`).bind(co, ...guestIds).all()).results : [];
  const staff = emps.results.concat(guests).map((e) => {
    let p = {}; try { p = JSON.parse(e.prof || '{}') || {}; } catch (x) {}
    const away = isDay(p.away) && p.away <= d ? { k: 'annual', d1: p.away, d2: '', away: 1 } : null;
    const wod = Number.isInteger(p.wod) && p.wod >= 0 && p.wod <= 6 ? p.wod : null;
    const w = where[e.id] || '', at = w && w !== e.br ? w : '';
    const pl = planOn(PLAN, e.id, d), sv = saved[e.id], worked = sv && (sv.off || sv.s);
    const plan = pl ? { k: 'plan', d1: pl[0], d2: pl[1] } : null;
    return { id: e.id, code: e.code || '', name: e.name || '', br: e.br || '', job: e.job || '', leave: leave[e.id] || away || (plan && !worked ? plan : null), plan, newFrom: newFrom[e.id] && newFrom[e.id].br !== e.br ? newFrom[e.id] : null, row: saved[e.id] || null, wod, isWo: wod !== null && wod === dow(d), at, guest: !home.has(e.id), wo: +e.wo || 0, hrs: +e.hrs || 0 };
  });
  const kall = await keysOf(env, co, d);
  return { d, today: kwDay(), staff, shifts: SHIFTS, holiday: hol, keys: br ? (kall[br] || {}) : kall };
}

// 🔑 who holds the branch's two keys that day (S1 · S2): x:sched:keys:<co>:<day> → { <br>: { k1: <emp>, k2: <emp> } }
async function keysOf(env, co, d) { try { return JSON.parse((await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(`x:sched:keys:${co}:${d}`).first())?.v || '{}') || {}; } catch (e) { return {}; } }
async function saveKeys(env, co, d, br, keys) {
  if (!keys || typeof keys !== 'object' || !br || !isDay(d)) return;
  const sheet = await day(env, co, d, br), ok = new Set(sheet.staff.filter((e) => !e.leave && (!e.at || e.at === br)).map((e) => e.id));
  const k1 = ok.has(str(keys.k1, 20)) ? str(keys.k1, 20) : '', k2 = ok.has(str(keys.k2, 20)) ? str(keys.k2, 20) : '';
  const all = await keysOf(env, co, d);
  if (k1 || k2) all[br] = { ...(k1 ? { k1 } : {}), ...(k2 ? { k2 } : {}) }; else delete all[br];
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(`x:sched:keys:${co}:${d}`, JSON.stringify(all)).run();
}

// write a branch's (or HR's) hours for one day; leave days and other branches' staff are skipped
// 🕘 change log: one line per change (old → new, who, when)
const rowTxt = (r) => (r.off ? 'Off' : r.s && r.t ? `${r.s}-${r.t}` + (r.s2 && r.t2 ? ` + ${r.s2}-${r.t2}` : '') : '') + (r.n ? ` · ${r.n}` : '');
// 🗒 the admin log: one line for each admin action (staff edits, imports, balances, branch settings, announcements …)
export async function audit(env, co, by, k, e, what) { try { await ensure(env); await env.DB.prepare('INSERT INTO stf_audit (co, at, "by", k, e, what) VALUES (?, ?, ?, ?, ?, ?)').bind(co, Date.now(), String(by || '').slice(0, 60), k, e || '', String(what || '').slice(0, 400)).run(); } catch (x) {} }
const logIt = (env, co, d, e, old, nw, by, at) => env.DB.prepare('INSERT INTO stf_sched_log (co, d, e, old, new, "by", at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(co, d, e, old, nw, by, at);
// 🔒 closed months: x:sched:close:<co> → { 'YYYY-MM': { by, at } }; the report then comes from x:sched:closesnap:<co>:<YYYY-MM>
async function closedMonths(env, co) { try { return JSON.parse((await kvGet(env, `x:sched:close:${co}`)) || '{}') || {}; } catch (e) { return {}; } }
async function save(env, co, d, br, list, by) {
  await ensure(env);
  if ((await closedMonths(env, co))[String(d).slice(0, 7)]) return json({ error: 'This month is closed. Ask the admin to reopen it.', closed: 1 }, 423);
  const sheet = await day(env, co, d, br);
  const mine = new Map(sheet.staff.map((e) => [e.id, e]));
  const now = Date.now(), st = [];
  for (const r of Array.isArray(list) ? list.slice(0, 300) : []) {
    const e = mine.get(str(r.e, 20));
    if (!e || (e.leave && e.leave.k !== 'plan')) continue;
    if (br && e.at && e.at !== br) continue; // working at another branch that day: that branch sets the hours
    const wbr = br || e.at || e.br;
    const off = r.off ? 1 : 0, s = off ? '' : str(r.s, 5), t = off ? '' : str(r.t, 5), n = str(r.n, 80);
    let s2 = off ? '' : str(r.s2, 5), t2 = off ? '' : str(r.t2, 5);
    const was = e.row ? rowTxt(e.row) : '';
    if (!off && !s && !t) { st.push(env.DB.prepare('DELETE FROM stf_sched WHERE co=? AND d=? AND e=?').bind(co, d, e.id)); if (was) st.push(logIt(env, co, d, e.id, was, '', by, now)); continue; }
    if (!off && (!isTime(s) || !isTime(t))) return json({ error: `Check the hours for ${e.name}` }, 400);
    if (!s2 && !t2) { s2 = ''; t2 = ''; } else if (!isTime(s2) || !isTime(t2)) return json({ error: `Check the second shift for ${e.name}` }, 400);
    st.push(env.DB.prepare(`INSERT INTO stf_sched (co, d, e, br, s, t, s2, t2, off, n, "by", at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (co, d, e) DO UPDATE SET br=excluded.br, s=excluded.s, t=excluded.t, s2=excluded.s2, t2=excluded.t2, off=excluded.off, n=excluded.n, "by"=excluded."by", at=excluded.at`).bind(co, d, e.id, wbr, s, t, s2, t2, off, n, by, now));
    const now2 = rowTxt({ s, t, s2, t2, off, n }); if (now2 !== was) st.push(logIt(env, co, d, e.id, was, now2, by, now));
  }
  if (st.length) await env.DB.batch(st);
  return json({ ok: true, saved: st.length });
}

// 📆 the same hours on more days (e.g. the rest of the week): the first day as sent; on the other days an empty row
// does not wipe what is already there, and staff on leave that day are skipped (save() does that)
async function saveDays(env, co, d, extra, br, list, by, lo, hi) {
  const first = await save(env, co, d, br, list, by);
  if (first.status !== 200) return first;
  const days = [...new Set((Array.isArray(extra) ? extra : []).filter((x) => isDay(x) && x !== d && x >= lo && x <= hi))].slice(0, 14);
  const keep = (Array.isArray(list) ? list : []).filter((r) => r && (r.off || (r.s && r.t)));
  // 🗓 weekly off days: on another day, someone whose fixed off day it is gets Off, and a "Weekly off" is not copied to a day that is not theirs
  const sheet = await day(env, co, d, br), wodOf = new Map(sheet.staff.map((e) => [e.id, e.wod]));
  const isWoNote = (r) => r.off && /weekly\s*off/i.test(r.n || '');
  for (const x of days) {
    const wd = dow(x), L = [];
    for (const r of keep) { const w = wodOf.get(r.e); if (w === wd) L.push({ e: r.e, off: 1, n: 'Weekly off' }); else if (!isWoNote(r)) L.push(r); }
    for (const [e, w] of wodOf) if (w === wd && !L.some((r) => r.e === e)) L.push({ e, off: 1, n: 'Weekly off' });
    const r = await save(env, co, x, br, L, by); if (r.status !== 200) return r;
  }
  return json({ ok: true, days: 1 + days.length });
}

const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v || '';
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, v);
// one private link for the whole company: x:sched:link:<co> → token, x:sched:tok:<token> → {co}
async function linkOf(env, co, renew) {
  const key = `x:sched:link:${co}`, cur = await kvGet(env, key);
  if (cur && !renew) return cur;
  const tok = token(), st = [kvSet(env, `x:sched:tok:${tok}`, JSON.stringify({ co })), kvSet(env, key, tok)];
  if (cur) st.unshift(env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:sched:tok:${cur}`));
  await env.DB.batch(st);
  return tok;
}
// each branch's 4-digit PIN, so a branch fills only its own staff
async function pinOf(env, co, br, renew) {
  const key = `x:sched:pin:${co}:${br}`, cur = await kvGet(env, key);
  if (cur && !renew) return cur;
  const a = new Uint32Array(1); crypto.getRandomValues(a);
  const pin = String(1000 + (a[0] % 9000));
  await kvSet(env, key, pin).run();
  return pin;
}
async function byToken(env, tok) {
  if (!/^[A-Za-z0-9]{18}$/.test(tok || '')) return null;
  try { const j = JSON.parse((await kvGet(env, `x:sched:tok:${tok}`)) || 'null'); return j && j.co ? j : null; } catch (e) { return null; }
}
// wrong PINs: 8 tries per branch every 15 minutes
async function pinOk(env, co, br, pin) {
  const fk = `x:sched:fail:${co}:${br}`, now = Date.now();
  let f = { n: 0, t: now }; try { f = JSON.parse((await kvGet(env, fk)) || 'null') || f; } catch (e) {}
  if (now - f.t > 15 * 60e3) f = { n: 0, t: now };
  if (f.n >= 8) return 'locked';
  const good = /^\d{4}$/.test(pin || '') && pin === (await pinOf(env, co, br, false));
  if (good) { if (f.n) await env.DB.prepare('DELETE FROM kv WHERE k=?').bind(fk).run(); return 'ok'; }
  f.n += 1; await kvSet(env, fk, JSON.stringify(f)).run();
  return 'bad';
}

// 👤 a personal link for each branch in charge: x:sched:pl:<co>:<emp> → token (20 chars), x:sched:pt:<token> → {co, e, dev}
// It opens that person's branch straight away (no branch list, no PIN) and works only on the first phone that opens it (dev).
async function plinkOf(env, co, e, renew) {
  const key = `x:sched:pl:${co}:${e}`, cur = await kvGet(env, key);
  if (cur && !renew) return cur;
  const tok = token(20), st = [kvSet(env, `x:sched:pt:${tok}`, JSON.stringify({ co, e, dev: '' })), kvSet(env, key, tok)];
  if (cur) st.unshift(env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:sched:pt:${cur}`));
  await env.DB.batch(st);
  return tok;
}
async function plinkRec(env, tok) {
  if (!/^[A-Za-z0-9]{20}$/.test(tok || '')) return null;
  try { const j = JSON.parse((await kvGet(env, `x:sched:pt:${tok}`)) || 'null'); return j && j.co && j.e ? j : null; } catch (e) { return null; }
}
// ✈ a branch in charge away (travel, leave): someone covers the branch for those days.
// x:sched:sub:<co> = [{ id, br, mgr, sub, d1, d2, by, at, end }]. In those days the manager's link is paused and the one covering opens that branch
// with their own link; the day after d2 it all goes back by itself. A link works only for a Branch In charge (their current branch) or the one covering.
const BI_RE = /^(Branch In charge|BI)$/i;
async function subList(env, co) { try { const L = JSON.parse((await kvGet(env, `x:sched:sub:${co}`)) || '[]'); return Array.isArray(L) ? L : []; } catch (e) { return []; } }
const subLive = (L, d = kwDay()) => L.filter((x) => !x.end && x.d1 <= d && x.d2 >= d);
const subNext = (L, d = kwDay()) => L.filter((x) => !x.end && x.d2 >= d);
// each branch's people for reminders: away managers out, the one covering in (first)
async function withSubs(env, co, byBr) {
  const live = subLive(await subList(env, co)); if (!live.length) return byBr;
  const ids = [...new Set(live.map((x) => x.sub))], who = {};
  for (let i = 0; i < ids.length; i += 40) { const part = ids.slice(i, i + 40); const r = await env.DB.prepare(`SELECT id, name, phone FROM stf_emp WHERE co=? AND act=1 AND id IN (${part.map(() => '?').join(',')})`).bind(co, ...part).all(); for (const x of r.results) who[x.id] = x; }
  for (const s of live) {
    const l = (byBr[s.br] || []).filter((x) => x.id !== s.mgr); const w = who[s.sub];
    if (w && !l.some((x) => x.id === w.id)) l.unshift({ id: w.id, name: w.name || '', phone: w.phone || '', plink: await plinkOf(env, co, w.id, false), cover: { until: s.d2 } });
    byBr[s.br] = l;
  }
  return byBr;
}
// ⏸ a branch with two in charge: the office can set one inactive. x:sched:bioff:<co> = { <emp>: { by, at } }
// Inactive: their link is paused and reminders skip them; Active again: the same link works.
async function offMap(env, co) { try { return JSON.parse((await kvGet(env, `x:sched:bioff:${co}`)) || '{}') || {}; } catch (e) { return {}; } }
const dmy = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}`;

// 📱 the link opens on one phone. First open: the WhatsApp number on file must be typed. On another phone the same
// number moves the link there (the old phone stops). 5 wrong numbers lock it until the office makes a new link.
async function phoneGate(env, req, L, recKey, failKey, phone) {
  const dev = str(req.headers.get('X-Dev'), 48);
  if (!/^[A-Za-z0-9]{16,48}$/.test(dev)) return json({ error: 'Open the link again.' }, 400);
  if (L.dev === dev) return null;
  const want = String(phone || '').replace(/\D/g, '').slice(-8);
  if (want.length < 7) return json({ error: 'Your WhatsApp number is not on file yet. Ask the office to add it, then open the link again.', lock: 1 }, 403);
  const fails = +(await kvGet(env, failKey)) || 0;
  if (fails >= 5) return json({ error: 'Too many wrong numbers. Ask the office for a new link.', lock: 1 }, 403);
  const got = String(req.headers.get('X-Phone') || '').replace(/\D/g, '').slice(-8);
  if (!got) return json({ error: L.dev ? 'This link was opened on another phone. Enter your WhatsApp number to use it on this phone.' : 'Enter your WhatsApp number', phone: 1, moved: L.dev ? 1 : 0 }, 401);
  if (got !== want) { await kvSet(env, failKey, String(fails + 1)).run(); return json({ error: 'This number does not match. Use the WhatsApp number this link was sent to.', phone: 1, left: 4 - fails }, 403); }
  await env.DB.batch([env.DB.prepare('DELETE FROM kv WHERE k=?').bind(failKey), kvSet(env, recKey, JSON.stringify({ ...L, dev, at: Date.now() }))]);
  L.dev = dev; return null;
}
export async function personalApi(env, req, url, tok, pass) {
  const L = await plinkRec(env, tok);
  if (!L) return json({ error: 'This link is not valid any more. Ask the office for the new one.' }, 404);
  const who = await env.DB.prepare('SELECT id, name, br, act, phone, job FROM stf_emp WHERE co=? AND id=?').bind(L.co, L.e).first();
  if (!who || !who.act) return json({ error: 'This link is not valid any more. Ask the office for the new one.' }, 404);
  // ✈ covering / away / still in charge
  const live = subLive(await subList(env, L.co)), cov = live.find((x) => x.sub === who.id), away = live.find((x) => x.mgr === who.id && !cov);
  if (away) { const s = await env.DB.prepare('SELECT name FROM stf_emp WHERE co=? AND id=?').bind(L.co, away.sub).first();
    return json({ error: `Your link is paused while you are away, until ${dmy(away.d2)}.${s ? ` ${s.name} is covering the branch.` : ''} It opens again by itself after that.`, lock: 1, away: 1 }, 403); }
  if (!cov && (await offMap(env, L.co))[who.id]) return json({ error: 'Your link is paused by the office for now. Ask the office if you need it.', lock: 1, off: 1 }, 403);
  if (!cov && (!who.br || !BI_RE.test(who.job || ''))) return json({ error: 'This link is not valid any more. Ask the office for the new one.', lock: 1 }, 404);
  if (!pass) { const g = await phoneGate(env, req, L, `x:sched:pt:${tok}`, `x:sched:fail:p:${tok}`, who.phone); if (g) return g; }
  const brs = await branches(env, L.co), b = brs.find((x) => x.id === (cov ? cov.br : who.br));
  if (!b) return json({ error: 'Branch not found.' }, 404);
  if (url.searchParams.get('bal') === '1') return balApi(env, req, L.co, b.id, who.name);
  if (url.searchParams.get('adj') === '1' && req.method === 'POST') return adjApi(env, await req.json().catch(() => ({})), L.co, b.id, who.name, 'mgr');
  if (url.searchParams.get('lp') === '1') return lpLink(env, req, L.co, b.id, who.name);
  if (url.searchParams.get('ann') === '1') {
    if (req.method === 'GET') return json({ anns: await annFor(env, L.co, L.e, b.id) });
    const body = await req.json().catch(() => ({})); return annRead(env, L.co, L.e, b.id, str(body.id, 12));
  }
  if (url.searchParams.get('req') === '1') {
    // 🙋🔁 the branch manager: staff requests (off / leave) and shift swaps for this branch
    if (req.method === 'GET') return json(await reqBoard(env, L.co, b.id));
    const body = await req.json().catch(() => ({}));
    if (body.kind === 'swap') return swapDecide(env, L.co, str(body.id, 12), !!body.ok, who.name, 'mgr', '', b.id);
    const rr = await reqDecide(env, L.co, str(body.id, 12), !!body.ok, who.name, 'mgr', b.id);
    if (rr.status === 200 && body.ok) { await autoTry(env, L.co, 'req', str(body.id, 12)).catch(() => {}); const x = (await reqList(env, L.co)).find((y) => y.id === str(body.id, 12)); if (x) return json({ ok: true, req: x }); }
    return rr;
  }
  if (url.searchParams.get('conv') === '1') {
    // ⏱→⏳ the branch manager's side: approve the office's requests, or ask to turn someone's extra hours into off days
    if (req.method === 'GET') {
      const emps = (await env.DB.prepare('SELECT id, name, code, job, wo, hrs FROM stf_emp WHERE co=? AND br=? AND act=1 ORDER BY ord, name').bind(L.co, b.id).all()).results;
      const rb = await runBal(env, L.co, emps, kwDay()), cv = (await convList(env, L.co)).filter((x) => x.br === b.id).slice(-100);
      return json({ staff: emps.map((e) => ({ id: e.id, name: e.name, code: e.code, job: e.job, hrs: (rb[e.id] || {}).hrs ?? (+e.hrs || 0), wo: (rb[e.id] || {}).wo ?? (+e.wo || 0), mo: (rb[e.id] || {}).mo ?? null })), list: cv });
    }
    const body = await req.json().catch(() => ({}));
    if (body.id) return convDecide(env, L.co, str(body.id, 12), !!body.ok, who.name, 'mgr', b.id);
    const e = await env.DB.prepare('SELECT br FROM stf_emp WHERE co=? AND id=?').bind(L.co, str(body.e, 20)).first();
    if (!e || e.br !== b.id) return json({ error: 'Not in your branch' }, 403);
    return convNew(env, L.co, str(body.e, 20), 'off', body.h, body.n, who.name, 'mgr');
  }
  const today = kwDay(), d = isDay(url.searchParams.get('d')) ? url.searchParams.get('d') : today;
  if (d < addDays(today, req.method === 'POST' ? -1 : -8) || d > addDays(today, 14)) return json({ error: 'Pick a day from yesterday to two weeks ahead.' }, 400);
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    if (body.week && typeof body.week === 'object') {
      // 📅 the week screen: each day's rows as sent (only yesterday … two weeks ahead)
      let n = 0; for (const [x, rows] of Object.entries(body.week).slice(0, 8)) { if (!isDay(x) || x < addDays(today, -1) || x > addDays(today, 14)) continue; const r = await save(env, L.co, x, b.id, rows, who.name + ' (link)'); if (r.status !== 200) return r; n++; }
      return json({ ok: true, days: n });
    }
    { const r = await saveDays(env, L.co, d, body.days, b.id, body.rows, who.name + ' (link)', addDays(today, -1), addDays(today, 14)); if (r.status === 200 && body.keys) await saveKeys(env, L.co, d, b.id, body.keys); return r; }
  }
  if (url.searchParams.get('week') === '1') {
    // 📅 7 days from d for the week screen
    const days = [...Array(7)].map((_, i) => addDays(d, i)).filter((x) => x <= addDays(today, 14));
    const sheets = await Promise.all(days.map((x) => day(env, L.co, x, b.id)));
    const cfg = (await brCfgAll(env, L.co))[b.id] || {};
    return json({ days, sheets: sheets.map((s) => ({ d: s.d, holiday: s.holiday, staff: s.staff.map((e) => ({ id: e.id, name: e.name, code: e.code, job: e.job, leave: !!e.leave, row: e.row, isWo: e.isWo, at: e.at, guest: e.guest })) })), shifts: shiftsOf(cfg), need: cfg.min || 2, min: addDays(today, -1), max: addDays(today, 14) });
  }
  const sheet = await day(env, L.co, d, b.id);
  { const rbal = await runBal(env, L.co, sheet.staff, today); sheet.staff.forEach((e) => { const o = rbal[e.id]; if (o) { e.wo = o.wo; e.hrs = o.hrs; if (o.mo != null) { e.mo = o.mo; e.moT = o.moT; e.moN = o.moN; e.n = o.n; } } }); }
  const bn = Object.fromEntries(brs.map((x) => [x.id, x.name]));
  sheet.staff.forEach((e) => { if (e.at) e.atName = bn[e.at] || ''; if (e.guest) e.fromName = bn[e.br] || ''; if (e.newFrom) e.newFromName = bn[e.newFrom.br] || ''; delete e.br; });
  const cfg = (await brCfgAll(env, L.co))[b.id] || {};
  // 🪪 documents of this branch's staff that end within 30 days (or ended): shown to the branch manager
  const docs = []; try { const d30 = addDays(today, 30), { results: PR } = await env.DB.prepare(`SELECT e.name, p.v prof FROM stf_emp e JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1 AND e.br=?`).bind(L.co, b.id).all();
    for (const r of PR || []) { let p = {}; try { p = JSON.parse(r.prof || '{}') || {}; } catch (x) {} for (const [k, l] of DOCS) if (isDay(p[k]) && p[k] <= d30) docs.push({ name: r.name, what: l, d: p[k] }); }
    docs.sort((a, c) => (a.d < c.d ? -1 : 1)); } catch (e) {}
  return json({ ...sheet, branch: b.name, brId: b.id, me: who.name, shifts: shiftsOf(cfg), cfg, docs: docs.slice(0, 20), min: addDays(today, -1), max: addDays(today, 14), status: await dayStatus(env, L.co, b.id, addDays(today, -1), addDays(today, 14)) });
}

// 🧾 previous balance, entered once by the branch manager: extra hours (stf_emp.hrs) and pending off days (stf_emp.wo) —
// the same fields the system already keeps. Each employee locks once saved; the office can open it again (sched-admin/balopen).
// x:sched:bal:<co> → { <emp>: { wo, hrs, wo0, hrs0, by, at } }
async function balLocks(env, co) { try { return JSON.parse((await kvGet(env, `x:sched:bal:${co}`)) || '{}') || {}; } catch (e) { return {}; } }
// 🧮 running balance: what the manager entered (up to the day before x:sched:bal upto, else x:sched:balfrom:<co>)
// + from the next day on: extra hours over 8 a day from the schedule, and one off due every 7 days (leave days left out) minus the weekly offs taken.
// Counted up to `upto` (today); days ahead are not counted. emps: [{ id, wo, hrs }] → { <id>: { wo, hrs, wo0, hrs0, from, exM, due, taken } }
// 🗓 from M4_FROM: each employee has M4_N off days a month, taken any day. Each off taken comes off them; when they are used up,
// further offs come off the pending days. What is left at month end is added to the pending days. Before M4_FROM: the weekly rule above.
export const M4_FROM = '2027-01-01', M4_N = 4;
const ymAdd = (m, k) => { const [y, mo] = m.split('-').map(Number), d = new Date(Date.UTC(y, mo - 1 + k, 1)); return d.toISOString().slice(0, 7); };
// ✏ balance edits by the admin or the branch manager, any time: x:sched:adj:<co> → [{ id, e, k: 'wo'|'hrs'|'mo', v (change), d, by, at, from, why, was, to }]
// 'mo' changes that month's allowance; days a month per employee: x:sched:m4n:<co> → { <emp>: n } (else M4_N)
async function adjList(env, co) { try { const a = JSON.parse((await kvGet(env, `x:sched:adj:${co}`)) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
async function m4nMap(env, co) { try { return JSON.parse((await kvGet(env, `x:sched:m4n:${co}`)) || '{}') || {}; } catch (e) { return {}; } }
export async function runBal(env, co, emps, upto) {
  const lk = await balLocks(env, co), def = (await kvGet(env, `x:sched:balfrom:${co}`)) || '', out = {}, from = {};
  for (const e of emps) { const u = lk[e.id] && lk[e.id].upto; from[e.id] = isDay(u) ? addDays(u, 1) : isDay(def) ? def : ''; out[e.id] = { wo: +e.wo || 0, hrs: +e.hrs || 0, wo0: +e.wo || 0, hrs0: +e.hrs || 0, from: from[e.id], exM: 0, due: 0, taken: 0 }; }
  const M4 = upto >= M4_FROM, lo = [...Object.values(from).filter(Boolean), ...(M4 ? [M4_FROM] : [])].sort()[0];
  const [ADJ, M4N] = await Promise.all([adjList(env, co), m4nMap(env, co)]);
  const CV = await convList(env, co), applyConv = () => {
    for (const a of ADJ) { const o = out[a.e]; if (!o || a.k === 'mo' || a.d > upto || (o.from && a.d < o.from)) continue; o[a.k] = Math.round((o[a.k] + a.v) * 100) / 100; }
    // ⏱→⏳ approved conversions dated from the counting start: hours leave the extra balance; to off days also adds days
    for (const c of CV) { const o = out[c.e]; if (!o || c.st !== 'ok' || c.d > upto || (o.from && c.d < o.from)) continue;
      o.hrs = Math.round((o.hrs - c.h) * 100) / 100; if (c.k === 'off') o.wo = Math.round((o.wo + c.days) * 100) / 100; o.conv = (o.conv || 0) + c.h; }
    return out; };
  if (!lo || lo > upto) return applyConv();
  const [rows, lv] = await Promise.all([
    env.DB.prepare('SELECT e, d, s, t, s2, t2, off, n FROM stf_sched WHERE co=? AND d>=? AND d<=?').bind(co, lo, upto).all(),
    env.DB.prepare("SELECT e, d1, d2 FROM hr_leave WHERE co=? AND st='ok' AND d1<=? AND d2>=?").bind(co, upto, lo).all(),
  ]);
  const rb = {}; for (const r of rows.results) (rb[r.e] = rb[r.e] || {})[r.d] = r;
  const lb = {}; for (const l of lv.results) (lb[l.e] = lb[l.e] || []).push(l);
  // 🌴 approved leave from the leave plan / the employee's link counts as leave too (unless they worked that day)
  { const P = await lpApproved(env, co); for (const [e, ps] of Object.entries(P)) for (const [a, b] of ps) if (b >= lo && a <= upto) (lb[e] = lb[e] || []).push({ d1: a, d2: b, plan: 1 }); }
  for (const e of emps) {
    const o = out[e.id], start = o.from || (M4 ? M4_FROM : ''); if (!start || start > upto) continue;
    // weeks of 7 working-calendar days (leave days left out): a full week owes one off; the week in progress owes
    // nothing yet, but an extra off taken in it (more than one) already counts against the balance
    let n = 0; const wk = [], mt = {};
    for (let d = start; d <= upto; d = addDays(d, 1)) {
      { const lr = (lb[e.id] || []).find((l) => l.d1 <= d && l.d2 >= d), r0 = (rb[e.id] || {})[d]; if (lr && !(lr.plan && r0 && (r0.off || r0.s))) continue; }
      if (d >= M4_FROM) { const r = (rb[e.id] || {})[d]; if (!r) continue;   // 🗓 the monthly rule
        if (r.off) { if (!/sick|public holiday|in\s*lieu/i.test(r.n || '')) { const m = d.slice(0, 7); mt[m] = (mt[m] || 0) + 1; o.taken++; } continue; }
        const w = (r.s && r.t ? spanM(r.s, r.t) : 0) + (r.s2 && r.t2 ? spanM(r.s2, r.t2) : 0); if (w > 480) o.exM += w - 480; continue; }
      const k = Math.floor(n / 7); n++; wk[k] = wk[k] || 0; const r = (rb[e.id] || {})[d]; if (!r) continue;
      if (r.off) { if (!/sick|public holiday|in\s*lieu/i.test(r.n || '')) { o.taken++; wk[k]++; } continue; }
      const w = (r.s && r.t ? spanM(r.s, r.t) : 0) + (r.s2 && r.t2 ? spanM(r.s2, r.t2) : 0);
      if (w > 480) o.exM += w - 480;
    }
    o.due = Math.floor(n / 7);
    let dl = 0; wk.forEach((c, k) => { dl += (k < o.due ? 1 - c : -Math.max(0, c - 1)); });
    let md = 0; const cm = upto.slice(0, 7);
    if (M4) { const NE = Number.isFinite(+M4N[e.id]) ? +M4N[e.id] : M4_N, allow = (m) => NE + ADJ.filter((a) => a.e === e.id && a.k === 'mo' && a.d.slice(0, 7) === m).reduce((s, a) => s + a.v, 0);
      for (let m = (start > M4_FROM ? start : M4_FROM).slice(0, 7); m <= cm; m = ymAdd(m, 1)) { const tk = mt[m] || 0, al = allow(m); md += m < cm ? al - tk : -Math.max(0, tk - al); }
      const al = allow(cm); o.moRaw = al - (mt[cm] || 0); o.mo = Math.max(0, o.moRaw); o.moT = mt[cm] || 0; o.moN = al; o.n = NE; }
    o.wo = Math.round((o.wo0 + dl + md) * 100) / 100;
    o.hrs = Math.round((o.hrs0 + o.exM / 60) * 100) / 100;
  }
  return applyConv();
}
// ⏱→⏳ extra hours conversions: x:sched:conv:<co> → [{ id, e, br, k: 'off'|'paid', h, days, n, d, st: 'mgr'|'adm'|'ok'|'no', by, at, mgr, adm }]
// To off days (every 8 hours = 1 pending day, in half days) needs the branch manager AND the admin: whoever starts it approves it,
// the other side then approves (st 'mgr' waits for the manager, 'adm' for the admin). Paid is the admin alone.
async function convList(env, co) { try { const a = JSON.parse((await kvGet(env, `x:sched:conv:${co}`)) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
const convSave = (env, co, a) => kvSet(env, `x:sched:conv:${co}`, JSON.stringify(a.slice(-3000))).run();
function convCheck(k, h) {
  h = Math.round(+h * 100) / 100;
  if (!Number.isFinite(h) || h <= 0 || h > 2000) return { error: 'Check the hours' };
  if (k === 'off' && Math.round(h * 100) % 400) return { error: 'For off days use 4, 8, 12, 16 … hours (every 8 hours = 1 day)' };
  return { h, days: k === 'off' ? h / 8 : 0 };
}
async function convNew(env, co, e, k, hIn, n, by, side) {
  const emp = await env.DB.prepare('SELECT id, br, wo, hrs FROM stf_emp WHERE co=? AND id=? AND act=1').bind(co, e).first();
  if (!emp) return json({ error: 'Employee not found' }, 404);
  const c = convCheck(k, hIn); if (c.error) return json(c, 400);
  const bal = (await runBal(env, co, [emp], kwDay()))[emp.id] || {}, pend = (await convList(env, co)).filter((x) => x.e === e && (x.st === 'mgr' || x.st === 'adm')).reduce((s, x) => s + x.h, 0);
  if (c.h > (bal.hrs || 0) - pend + 0.001) return json({ error: `Only ${Math.max(0, Math.round(((bal.hrs || 0) - pend) * 100) / 100)} extra hours are free to convert` }, 400);
  const now = Date.now(), a = await convList(env, co), sign = { by, at: now };
  const rec = { id: token(10), e, br: emp.br, k, h: c.h, days: c.days, n: str(n, 120), d: kwDay(), by, at: now,
    ...(side === 'adm' ? { adm: sign, st: k === 'paid' ? 'ok' : 'mgr' } : { mgr: sign, st: 'adm' }) };
  a.push(rec); await convSave(env, co, a);
  if (rec.st === 'adm') { await autoTry(env, co, 'conv', rec.id).catch(() => {}); const x = (await convList(env, co)).find((y) => y.id === rec.id); if (x) return json({ ok: true, conv: x }); }
  return json({ ok: true, conv: rec });
}
async function convDecide(env, co, id, ok, by, side, br) {
  const a = await convList(env, co), c = a.find((x) => x.id === id);
  if (!c || (br && c.br !== br)) return json({ error: 'Not found' }, 404);
  if (c.st !== side) return json({ error: 'Already decided' }, 409);
  c[side] = { by, at: Date.now() }; c.st = ok ? 'ok' : 'no'; if (ok) c.d = kwDay();
  await convSave(env, co, a); return json({ ok: true, conv: c });
}
// 🕘 attendance from the employee's own link: x:att:<co>:<day>:<emp> → { in, out, inLoc, outLoc } (ms, Kuwait day)
// a location is kept when the phone gives one; m = metres from the branch when the branch's location is set in Branch hours
const metres = (a, b, c, d) => { const R0 = 6371e3, r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return Math.round(2 * R0 * Math.asin(Math.sqrt(x))); };
async function attGet(env, co, d, e) { try { return JSON.parse((await kvGet(env, `x:att:${co}:${d}:${e}`)) || 'null'); } catch (x) { return null; } }
async function attSet(env, co, emp, body) {
  const d = kwDay(), k = body.k === 'out' ? 'out' : 'in', o = (await attGet(env, co, d, emp.id)) || {};
  if (k === 'in' && o.in) return json({ error: 'You checked in already today.', att: o }, 409);
  if (k === 'out' && !o.in) return json({ error: 'Check in first.' }, 400);
  if (k === 'out' && o.out) return json({ error: 'You checked out already today.', att: o }, 409);
  const c = (await brCfgAll(env, co))[emp.br] || {}, la = parseFloat(body.lat), ln = parseFloat(body.lng);
  let L = { no: 1 };
  if (Number.isFinite(la) && Number.isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180) { L = { lat: Math.round(la * 1e5) / 1e5, lng: Math.round(ln * 1e5) / 1e5, acc: Math.min(99999, Math.round(+body.acc || 0)) }; if (Number.isFinite(c.lat)) L.m = metres(c.lat, c.lng, L.lat, L.lng); }
  o[k] = Date.now(); o[k + 'Loc'] = L; o.br = emp.br;
  await env.DB.batch([kvSet(env, `x:att:${co}:${d}:${emp.id}`, JSON.stringify(o)), kvSet(env, `x:attu:${co}:${emp.id}`, String(o.in))]);  // x:attu = has used check-in at least once
  return json({ ok: true, att: o });
}
// 📢 announcements: x:ann:<co> → [{ id, txt, brs: [] (all) | [branch ids], at, by, del }] · read marks x:annr:<co>:<id>:<emp> → time
async function annList(env, co) { try { const a = JSON.parse((await kvGet(env, `x:ann:${co}`)) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
const annLive = (a, br) => !a.del && (!a.brs || !a.brs.length || a.brs.includes(br)) && a.at > Date.now() - 60 * 864e5;
async function annFor(env, co, e, br) {
  const A = (await annList(env, co)).filter((a) => annLive(a, br)).slice(-20); if (!A.length) return [];
  const pre = `x:annr:${co}:`, ks = A.map((a) => pre + a.id + ':' + e);
  const got = new Set((await env.DB.prepare(`SELECT k FROM kv WHERE k IN (${ks.map(() => '?').join(',')})`).bind(...ks).all()).results.map((x) => x.k));
  return A.map((a) => ({ id: a.id, txt: a.txt, at: a.at, by: a.by, read: got.has(pre + a.id + ':' + e) })).reverse();
}
async function annRead(env, co, e, br, id) {
  if (!(await annList(env, co)).some((a) => a.id === id && annLive(a, br))) return json({ error: 'Not found' }, 404);
  await kvSet(env, `x:annr:${co}:${id}:${e}`, String(Date.now())).run(); return json({ ok: true });
}
// 🪪 documents: civil ID, residency, passport and contract end dates (kept in the staff profile); due = within 60 days or past
const DOCS = [['civilExp', 'Civil ID'], ['resExp', 'Residency'], ['passportExp', 'Passport'], ['contractExp', 'Contract']];
// 🙋 requests from the employee's own link: x:sched:req:<co> → [{ id, e, br, k: 'off'|'annual', d1, d2, days, n, st, at, mgr, adm }]
// st: 'mgr' waits for the branch manager, then 'adm' waits for the admin, then 'ok' (applied) · 'no' refused · 'x' cancelled by the employee.
// Off days (from the pending balance) are written into the schedule as Off when the admin approves; annual leave shows as leave like the leave plan.
async function reqList(env, co) { try { const a = JSON.parse((await kvGet(env, `x:sched:req:${co}`)) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
const reqSave = (env, co, a) => kvSet(env, `x:sched:req:${co}`, JSON.stringify(a.slice(-3000))).run();
const dayCount = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;
const overlap = (a1, a2, b1, b2) => a1 <= b2 && b1 <= a2;
// 🌴 annual leave left this year: entitled (HR balance or the company default) + carried − approved in HR − approved/waiting here
async function annualLeft(env, co, e, y, RQ) {
  let cfg = {}; try { cfg = JSON.parse((await kvGet(env, `v2:co:${co}:hrcfg`)) || '{}') || {}; } catch (x) {}
  const def = Number.isFinite(+cfg.annualDays) && cfg.annualDays !== '' && cfg.annualDays != null ? +cfg.annualDays : 30;
  let hb = {}; try { hb = JSON.parse(((await env.DB.prepare('SELECT v FROM hr_bal WHERE co=? AND e=?').bind(co, e).first().catch(() => null)) || {}).v || '{}') || {}; } catch (x) {}
  const used = +(((await env.DB.prepare("SELECT COALESCE(SUM(days),0) n FROM hr_leave WHERE co=? AND e=? AND k='annual' AND st='ok' AND substr(d1,1,4)=?").bind(co, e, y).first().catch(() => null)) || {}).n || 0);
  const mine = (RQ || []).filter((r) => r.e === e && r.k === 'annual' && r.d1.slice(0, 4) === y), ok = mine.filter((r) => r.st === 'ok').reduce((s, r) => s + r.days, 0), wait = mine.filter((r) => r.st === 'mgr' || r.st === 'adm').reduce((s, r) => s + r.days, 0);
  const left = Math.round(((hb.annual ?? def) + (+hb.carry || 0) - used - ok) * 10) / 10;
  return { left, free: Math.round((left - wait) * 10) / 10 };
}
// pending offs still free to ask for: the balance now − days waiting − approved days not yet passed
async function offFree(env, co, emp, RQ) {
  const today = kwDay(), b = ((await runBal(env, co, [emp], today))[emp.id] || {}).wo ?? (+emp.wo || 0);
  let held = 0; for (const r of RQ) { if (r.e !== emp.id || r.k !== 'off') continue; if (r.st === 'mgr' || r.st === 'adm') held += r.days; else if (r.st === 'ok') for (let d = r.d1; d <= r.d2; d = addDays(d, 1)) if (d > today) held++; }
  return { bal: b, free: Math.round((b - held) * 100) / 100 };
}
async function reqNew(env, co, emp, body) {
  const today = kwDay(), k = body.k === 'annual' ? 'annual' : 'off', d1 = String(body.d1 || ''), d2 = String(body.d2 || body.d1 || '');
  if (!realDay(d1) || !realDay(d2) || d2 < d1) return json({ error: 'Check the dates.' }, 400);
  if (d1 <= today) return json({ error: 'Pick a day from tomorrow on.' }, 400);
  if (d1 > addDays(today, 400)) return json({ error: 'That is too far ahead.' }, 400);
  const days = dayCount(d1, d2); if (days > (k === 'off' ? 14 : 60)) return json({ error: k === 'off' ? 'Up to 14 off days at a time.' : 'Up to 60 days at a time.' }, 400);
  const cl = await closedMonths(env, co); for (let d = d1; d <= d2; d = addDays(d, 1)) if (cl[d.slice(0, 7)]) return json({ error: 'That month is closed.' }, 400);
  const RQ = await reqList(env, co);
  if (RQ.some((r) => r.e === emp.id && ['mgr', 'adm', 'ok'].includes(r.st) && overlap(d1, d2, r.d1, r.d2))) return json({ error: 'You already have a request on these days.' }, 409);
  if (k === 'off') { const f = await offFree(env, co, emp, RQ); if (days > f.free + 0.001) return json({ error: `You have ${Math.max(0, f.free)} pending off days free to ask for.` }, 400); }
  else { const a = await annualLeft(env, co, emp.id, d1.slice(0, 4), RQ); if (days > a.free + 0.001) return json({ error: `You have ${Math.max(0, a.free)} annual leave days left.` }, 400); }
  const rec = { id: token(10), e: emp.id, br: emp.br, k, d1, d2, days, n: str(body.n, 120), st: 'mgr', at: Date.now() };
  RQ.push(rec); await reqSave(env, co, RQ); return json({ ok: true, req: rec });
}
// the branch manager (side 'mgr') or the admin (side 'adm') decides; the admin's yes applies it
async function reqDecide(env, co, id, ok, by, side, br) {
  const RQ = await reqList(env, co), r = RQ.find((x) => x.id === id);
  if (!r || (br && r.br !== br)) return json({ error: 'Not found' }, 404);
  if (side === 'mgr' ? r.st !== 'mgr' : !(r.st === 'adm' || (!ok && r.st === 'mgr'))) return json({ error: 'Already decided' }, 409);
  r[side] = { by, at: Date.now() };
  if (!ok) { r.st = 'no'; await reqSave(env, co, RQ); return json({ ok: true, req: r }); }
  if (side === 'mgr') { r.st = 'adm'; await reqSave(env, co, RQ); return json({ ok: true, req: r }); }
  const today = kwDay();
  if (r.k === 'off') {
    // ⏳ off days from the pending balance: written as Off on each day (the balance goes down as each day passes)
    for (let d = r.d1; d <= r.d2; d = addDays(d, 1)) { const x = await save(env, co, d, '', [{ e: r.e, off: 1, n: 'Off (pending)' }], by + ' (request)'); if (x.status !== 200) return x; }
    r.st = 'ok'; await reqSave(env, co, RQ);
  } else {
    // 🌴 annual leave: shown as leave from now on; hours already set on those days are cleared
    r.st = 'ok'; await reqSave(env, co, RQ);
    const rows = (await env.DB.prepare('SELECT d FROM stf_sched WHERE co=? AND e=? AND d>=? AND d<=?').bind(co, r.e, r.d1 > today ? r.d1 : addDays(today, 1), r.d2).all()).results;
    for (const x of rows) await save(env, co, x.d, '', [{ e: r.e }], by + ' (leave)');
  }
  return json({ ok: true, req: r });
}
// 🤖 auto-approval rules: x:sched:auto:<co> → { off: { on, max }, annual: { on, max }, conv: { on, maxH }, min: true }
// once the branch manager agrees, a request (or a conversion the manager made) that fits the rule is approved as "Auto (rule)".
// min: only when the branch keeps its minimum staff on each of those days (a day not set yet counts its staff without leave or weekly off).
async function autoCfg(env, co) { try { return JSON.parse((await kvGet(env, `x:sched:auto:${co}`)) || '{}') || {}; } catch (e) { return {}; } }
function cleanAuto(x) {
  const n = (v, lo, hi) => { const k = Math.round(+v * 10) / 10; return Number.isFinite(k) ? Math.max(lo, Math.min(hi, k)) : lo; }, o = {};
  if (x && x.off) o.off = { on: !!x.off.on, max: n(x.off.max, 1, 7) };
  if (x && x.annual) o.annual = { on: !!x.annual.on, max: n(x.annual.max, 1, 60) };
  if (x && x.conv) o.conv = { on: !!x.conv.on, maxH: n(x.conv.maxH, 1, 200) };
  o.min = !(x && x.min === false); return o;
}
async function keepsMin(env, co, br, e, d1, d2) {
  const min = +((await brCfgAll(env, co))[br] || {}).min || 0; if (!min) return true;
  for (let d = d1; d <= d2; d = addDays(d, 1)) {
    const s = await day(env, co, d, br), wd = new Date(d + 'T00:00:00Z').getUTCDay();
    const mine = s.staff.filter((x) => x.id !== e && (x.at ? x.at === br : x.br === br) && !(x.leave && x.leave.k !== 'plan') && !x.leave);
    const set = mine.some((x) => x.row);
    const n = mine.filter((x) => (set ? x.row && !x.row.off && x.row.s && x.row.t : x.wod !== wd)).length;
    if (n < min) return false;
  }
  return true;
}
async function autoTry(env, co, kind, id) {
  const C = await autoCfg(env, co), by = 'Auto (rule)';
  if (kind === 'req') {
    const r = (await reqList(env, co)).find((x) => x.id === id); if (!r || r.st !== 'adm') return;
    const rule = r.k === 'off' ? C.off : C.annual; if (!rule || !rule.on || r.days > rule.max) return;
    if (C.min !== false && !(await keepsMin(env, co, r.br, r.e, r.d1, r.d2))) return;
    await reqDecide(env, co, id, true, by, 'adm');
  } else if (kind === 'conv') {
    const c = (await convList(env, co)).find((x) => x.id === id); if (!c || c.st !== 'adm' || !C.conv || !C.conv.on || c.h > C.conv.maxH) return;
    await convDecide(env, co, id, true, by, 'adm');
  }
}
// 📊 one branch, one day: minutes with nobody and minutes under the minimum while open (30-minute steps, same as Daily schedule)
function covDay(rows, cfg) {
  const N = 48, n = new Array(N).fill(0), toM = (v) => +v.slice(0, 2) * 60 + +v.slice(3);
  const add = (s, e) => { if (!s || !e) return; let a = toM(s), z = toM(e); if (z <= a) z += 1440; for (let i = 0; i < N; i++) { const m = i * 30; if (m >= a && m < z) n[i]++; } };
  let work = 0; for (const r of rows) { if (r.off || !r.s || !r.t) continue; work++; add(r.s, r.t); if (r.s2 && r.t2) add(r.s2, r.t2); }
  let a = n.findIndex((x) => x > 0), z = N - 1 - [...n].reverse().findIndex((x) => x > 0);
  if (cfg.open && cfg.close) { a = Math.round(toM(cfg.open) / 30); z = Math.round((cfg.close === '00:00' ? 1440 : toM(cfg.close)) / 30) - 1; if (z < a) z = N - 1; }
  let gap = 0, low = 0; if (a >= 0) for (let i = a; i <= z; i++) { if (!n[i]) gap += 30; else if (cfg.min > 1 && n[i] < cfg.min) low += 30; }
  return { work, gap, low };
}
// 🔁 shift swaps: x:sched:swap:<co> → [{ id, br, d, a, b, ra, rb, st: 'peer'|'mgr'|'ok'|'no'|'x', at, peer, mgr }]
// a asks, b (same branch) agrees from their link, the branch manager approves: the two rows of that day change places.
async function swapList(env, co) { try { const a = JSON.parse((await kvGet(env, `x:sched:swap:${co}`)) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
const swapSave = (env, co, a) => kvSet(env, `x:sched:swap:${co}`, JSON.stringify(a.slice(-3000))).run();
const swRow = (r) => (r ? { s: r.s || '', t: r.t || '', s2: r.s2 || '', t2: r.t2 || '', off: r.off ? 1 : 0, n: r.n || '' } : null);
async function swapRows(env, co, d, a, b) {
  const r = (await env.DB.prepare('SELECT e, br, s, t, s2, t2, off, n FROM stf_sched WHERE co=? AND d=? AND e IN (?, ?)').bind(co, d, a, b).all()).results;
  return { A: r.find((x) => x.e === a) || null, B: r.find((x) => x.e === b) || null };
}
async function swapNew(env, co, emp, body) {
  const today = kwDay(), d = String(body.d || ''), b = str(body.with, 20);
  if (!isDay(d) || d <= today || d > addDays(today, 14)) return json({ error: 'Pick a day from tomorrow to two weeks ahead.' }, 400);
  if ((await closedMonths(env, co))[d.slice(0, 7)]) return json({ error: 'That month is closed.' }, 400);
  const mate = await env.DB.prepare('SELECT id, br, name FROM stf_emp WHERE co=? AND id=? AND act=1').bind(co, b).first();
  if (!mate || mate.br !== emp.br || mate.id === emp.id) return json({ error: 'Pick someone from your branch.' }, 400);
  const { A, B } = await swapRows(env, co, d, emp.id, b);
  if (!A || !B) return json({ error: 'Both of you need hours (or Off) set on that day first.' }, 400);
  if (A.br !== emp.br || B.br !== emp.br) return json({ error: 'One of you works at another branch that day.' }, 400);
  if (rowTxt(A) === rowTxt(B)) return json({ error: 'You both have the same hours that day.' }, 400);
  const SW = await swapList(env, co);
  if (SW.some((s) => s.d === d && (s.st === 'peer' || s.st === 'mgr') && [s.a, s.b].some((x) => x === emp.id || x === b))) return json({ error: 'There is already a swap waiting for that day.' }, 409);
  const rec = { id: token(10), br: emp.br, d, a: emp.id, b, ra: rowTxt(A), rb: rowTxt(B), n: str(body.n, 120), st: 'peer', at: Date.now() };
  SW.push(rec); await swapSave(env, co, SW); return json({ ok: true, swap: rec });
}
// side: 'peer' (the colleague, from their link) · 'mgr' (the branch manager) · 'x' (the one who asked, to cancel)
async function swapDecide(env, co, id, ok, by, side, who, br) {
  const SW = await swapList(env, co), s = SW.find((x) => x.id === id);
  if (!s || (br && s.br !== br)) return json({ error: 'Not found' }, 404);
  if (side === 'peer' && (s.b !== who || s.st !== 'peer')) return json({ error: 'Already decided' }, 409);
  if (side === 'x' && (s.a !== who || !(s.st === 'peer' || s.st === 'mgr'))) return json({ error: 'Already decided' }, 409);
  if (side === 'mgr' && s.st !== 'mgr') return json({ error: 'Already decided' }, 409);
  const sign = { by, at: Date.now() };
  if (side === 'x') { s.st = 'x'; s.xat = sign.at; await swapSave(env, co, SW); return json({ ok: true, swap: s }); }
  s[side] = sign;
  if (!ok) { s.st = 'no'; await swapSave(env, co, SW); return json({ ok: true, swap: s }); }
  if (side === 'peer') { s.st = 'mgr'; await swapSave(env, co, SW); return json({ ok: true, swap: s }); }
  // ✓ the manager: only if both days are still as they were when it was asked
  const { A, B } = await swapRows(env, co, s.d, s.a, s.b);
  if (!A || !B || rowTxt(A) !== s.ra || rowTxt(B) !== s.rb) { s.st = 'no'; s.why = 'changed'; await swapSave(env, co, SW); return json({ error: 'The hours of that day changed since they asked. The swap was cancelled.' }, 409); }
  const x = await save(env, co, s.d, s.br, [{ e: s.a, ...swRow(B) }, { e: s.b, ...swRow(A) }], by + ' (swap)'); if (x.status !== 200) return x;
  s.st = 'ok'; await swapSave(env, co, SW); return json({ ok: true, swap: s });
}
// 🙋🔁 what a branch manager (or the admin, br '') sees: requests and swaps with names and how many are working those days
async function reqBoard(env, co, br) {
  const today = kwDay(), lo = addDays(today, -30);
  const [RQ, SW, emps, cfg] = await Promise.all([reqList(env, co), swapList(env, co), env.DB.prepare('SELECT id, name, code, br, job FROM stf_emp WHERE co=?').bind(co).all(), brCfgAll(env, co)]);
  const nm = Object.fromEntries(emps.results.map((e) => [e.id, e]));
  const reqs = RQ.filter((r) => (!br || r.br === br) && (r.st === 'mgr' || r.st === 'adm' || r.d2 >= lo)).slice(-200);
  const swaps = SW.filter((s) => (!br || s.br === br) && (s.st === 'peer' || s.st === 'mgr' || s.d >= lo)).slice(-200);
  // 👥 for each waiting request: the fewest staff working in the branch on its days (them left out), and who else is away then
  const open = reqs.filter((r) => r.st === 'mgr' || r.st === 'adm');
  if (open.length) {
    const hi = open.reduce((m, r) => (r.d2 > m ? r.d2 : m), today), dlo = open.reduce((m, r) => (r.d1 < m ? r.d1 : m), hi);
    const rows = (await env.DB.prepare("SELECT d, e, br FROM stf_sched WHERE co=? AND d>=? AND d<=? AND off=0 AND s<>''").bind(co, dlo, hi).all()).results;
    const PLAN = await lpApproved(env, co);
    for (const r of open) {
      let low = null, lowD = ''; for (let d = r.d1, i = 0; d <= r.d2 && i < 60; d = addDays(d, 1), i++) { const n = rows.filter((x) => x.d === d && x.br === r.br && x.e !== r.e).length; if (low == null || n < low) { low = n; lowD = d; } }
      r.low = low; r.lowD = lowD; r.min = ((cfg[r.br] || {}).min) || 2;
      r.clash = [...new Set([...RQ.filter((x) => x.id !== r.id && x.br === r.br && x.e !== r.e && ['mgr', 'adm', 'ok'].includes(x.st) && overlap(r.d1, r.d2, x.d1, x.d2)).map((x) => x.e),
        ...Object.entries(PLAN).filter(([e, ps]) => e !== r.e && (nm[e] || {}).br === r.br && ps.some(([a, b]) => overlap(r.d1, r.d2, a, b))).map(([e]) => e)])].map((e) => (nm[e] || {}).name || e);
    }
  }
  const N = (id) => { const e = nm[id] || {}; return { name: e.name || id, code: e.code || '', job: e.job || '' }; };
  return { reqs: reqs.map((r) => ({ ...r, who: N(r.e) })), swaps: swaps.map((s) => ({ ...s, aw: N(s.a), bw: N(s.b) })) };
}
async function adjApi(env, body, co, br, by, from) {
  body = body || {}; const e = str(body.e, 20);
  const emp = await env.DB.prepare('SELECT id, br, name, wo, hrs FROM stf_emp WHERE co=? AND id=? AND act=1').bind(co, e).first();
  if (!emp || (br && emp.br !== br)) return json({ error: 'Employee not found' }, 404);
  const num = (v, lo, hi) => { if (v === '' || v == null) return null; const x = Math.round(+v * 100) / 100; return Number.isFinite(x) && x >= lo && x <= hi ? x : NaN; };
  const today = kwDay(), now = Date.now(), cur = (await runBal(env, co, [emp], today))[emp.id] || {}, why = str(body.why, 120);
  const A = await adjList(env, co), done = [];
  if (body.n !== undefined && body.n !== '') { const n = num(body.n, 0, 31); if (!Number.isInteger(n)) return json({ error: 'Days a month: a whole number 0 – 31' }, 400);
    const M = await m4nMap(env, co), was = Number.isFinite(+M[e]) ? +M[e] : M4_N; if (n !== was) { if (n === M4_N) delete M[e]; else M[e] = n; await kvSet(env, `x:sched:m4n:${co}`, JSON.stringify(M)).run(); done.push(`days a month ${was} → ${n}`); } }
  const cur2 = done.length ? (await runBal(env, co, [emp], today))[emp.id] || {} : cur;
  for (const [k, lo, hi, base, lb] of [['mo', 0, 31, cur2.moRaw, 'off this month'], ['wo', -365, 365, cur2.wo, 'pending off'], ['hrs', -2000, 5000, cur2.hrs, 'extra hours']]) {
    const v = num(body[k], lo, hi); if (v === null) continue; if (Number.isNaN(v)) return json({ error: `Check ${lb}` }, 400);
    if (k === 'mo' && base == null) return json({ error: 'Off this month starts on 01/01/27' }, 400);
    const d = Math.round((v - (+base || 0)) * 100) / 100; if (Math.abs(d) < 0.001) continue;
    A.push({ id: now.toString(36) + k, e, k, v: d, d: today, by, at: now, from, why, was: k === 'mo' ? Math.max(0, +base || 0) : +base || 0, to: v }); done.push(`${lb} ${k === 'mo' ? Math.max(0, +base || 0) : +base || 0} → ${v}`); }
  if (!done.length) return json({ ok: true, same: 1 });
  await kvSet(env, `x:sched:adj:${co}`, JSON.stringify(A.slice(-5000))).run();
  await audit(env, co, by, 'balance', e, `${from === 'mgr' ? 'Branch manager' : 'Admin'} edit · ${emp.name} · ${done.join(' · ')}${why ? ' · ' + why : ''}`);
  const nb = (await runBal(env, co, [emp], today))[emp.id] || {};
  return json({ ok: true, bal: { wo: nb.wo, hrs: nb.hrs, mo: nb.mo ?? null, moN: nb.moN ?? null, n: nb.n ?? null } });
}
async function balApi(env, req, co, br, by) {
  const list = async () => (await env.DB.prepare('SELECT id, code, name, job, wo, hrs FROM stf_emp WHERE co=? AND br=? AND act=1 ORDER BY ord, name').bind(co, br).all()).results;
  // ✎ x:sched:balopen:<co> = '1': branch managers may change a saved balance (the first counting date stays as it was)
  let staff = await list(), locks = await balLocks(env, co); const open = (await kvGet(env, `x:sched:balopen:${co}`)) === '1';
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({})), items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    const mine = new Map(staff.map((e) => [e.id, e])), st = [], now = Date.now();
    const num = (v, lo, hi) => { const x = Math.round((+v) * 100) / 100; return v !== '' && v != null && Number.isFinite(x) && x >= lo && x <= hi ? x : null; };
    for (const it of items) {
      const e = mine.get(String(it.e || '')); if (!e || (locks[e.id] && !open)) continue;
      const wo = num(it.wo, 0, 365), hrs = num(it.hrs, -2000, 5000);
      if (wo == null || hrs == null) return json({ error: `Check the numbers for ${e.name}.` }, 400);
      const prev = locks[e.id];
      if (prev && Math.abs(wo - (+e.wo || 0)) < 0.001 && Math.abs(hrs - (+e.hrs || 0)) < 0.001) continue; // unchanged
      st.push(env.DB.prepare('UPDATE stf_emp SET wo=?, hrs=? WHERE co=? AND id=? AND br=?').bind(wo, hrs, co, e.id, br));
      // the balance is up to yesterday; a change later keeps the first date and the value before the very first entry
      locks[e.id] = { wo, hrs, wo0: prev ? prev.wo0 : +e.wo || 0, hrs0: prev ? prev.hrs0 : +e.hrs || 0, by, at: now, upto: prev && prev.upto ? prev.upto : addDays(kwDay(), -1), ...(prev ? { edits: (prev.edits || 0) + 1 } : {}) };
    }
    if (!st.length) return json({ error: 'Nothing to save.' }, 400);
    st.push(kvSet(env, `x:sched:bal:${co}`, JSON.stringify(locks)));
    for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
    staff = await list();
  }
  return json({ ok: true, open, staff: staff.map((e) => ({ id: e.id, code: e.code || '', name: e.name, job: e.job || '', wo: +e.wo || 0, hrs: +e.hrs || 0, done: locks[e.id] ? { by: locks[e.id].by, at: locks[e.id].at, upto: locks[e.id].upto || '' } : null })) });
}

// 👤 each employee's own read-only link: x:sched:el:<co>:<emp> → token (22), x:sched:et:<token> → { co, e, dev }
async function elinkMap(env, co, ids) {
  const pre = `x:sched:el:${co}:`, have = Object.fromEntries((await env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(pre, pre + '\uffff').all()).results.map((x) => [x.k.slice(pre.length), x.v]));
  const st = [];
  for (const id of ids) if (!have[id]) { const tok = token(22); have[id] = tok; st.push(kvSet(env, pre + id, tok), kvSet(env, `x:sched:et:${tok}`, JSON.stringify({ co, e: id, dev: '' }))); }
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
  return have;
}
async function elinkRec(env, tok) { if (!/^[A-Za-z0-9]{22}$/.test(tok || '')) return null; try { const j = JSON.parse((await kvGet(env, `x:sched:et:${tok}`)) || 'null'); return j && j.co && j.e ? j : null; } catch (e) { return null; } }
// ✏ the branch in charge edits their branch schedule from their own employee link (/me/<tok>/branch): same phone check as the link
export async function meBranchApi(env, req, url, etok) {
  const L = await elinkRec(env, etok); if (!L) return json({ error: 'This link is not valid any more. Ask the office for the new one.', lock: 1 }, 404);
  const who = await env.DB.prepare('SELECT phone, act FROM stf_emp WHERE co=? AND id=?').bind(L.co, L.e).first();
  if (!who || !who.act) return json({ error: 'This link is not valid any more. Ask the office for the new one.', lock: 1 }, 404);
  { const g = await phoneGate(env, req, L, `x:sched:et:${etok}`, `x:sched:fail:e:${etok}`, who.phone); if (g) return g; }
  let pt = await kvGet(env, `x:sched:pl:${L.co}:${L.e}`);
  if (!/^[A-Za-z0-9]{20}$/.test(pt || '') && subLive(await subList(env, L.co)).some((x) => x.sub === L.e)) pt = await plinkOf(env, L.co, L.e, false);   // ✈ covering a branch
  if (!/^[A-Za-z0-9]{20}$/.test(pt || '')) return json({ error: 'Only the branch in charge can edit the branch schedule.', lock: 1 }, 403);
  return personalApi(env, req, url, pt, true);
}
// 🏢 the branch name shown in the WhatsApp preview of an employee's own link (only the branch, never the name)
export async function meBranch(env, tok) {
  try { const L = await elinkRec(env, tok); if (!L) return '';
    const w = await env.DB.prepare('SELECT br, act FROM stf_emp WHERE co=? AND id=?').bind(L.co, L.e).first(); if (!w || !w.act || !w.br) return '';
    const b = (await branches(env, L.co)).find((x) => x.id === w.br); return String((b && b.name) || '').slice(0, 40);
  } catch (e) { return ''; }
}
export async function myApi(env, req, url, tok) {
  const L = await elinkRec(env, tok);
  if (!L) return json({ error: 'This link is not valid any more. Ask the office for the new one.', lock: 1 }, 404);
  const who = await env.DB.prepare('SELECT id, code, name, br, job, act, phone FROM stf_emp WHERE co=? AND id=?').bind(L.co, L.e).first();
  if (!who || !who.act) return json({ error: 'This link is not valid any more. Ask the office for the new one.', lock: 1 }, 404);
  { const g = await phoneGate(env, req, L, `x:sched:et:${tok}`, `x:sched:fail:e:${tok}`, who.phone); if (g) return g; }
  await ensure(env);
  if (req.method === 'GET') await kvSet(env, `x:sched:eo:${L.co}:${L.e}`, String(Date.now())).run().catch(() => {});  // 📱 last time they opened their link
  if (req.method === 'POST') {
    // 🙋 ask for off days / annual leave · 🔁 ask a colleague to swap a day · answer a colleague · cancel
    const body = await req.json().catch(() => ({})), emp = await env.DB.prepare('SELECT id, br, wo, hrs FROM stf_emp WHERE co=? AND id=?').bind(L.co, L.e).first();
    if (url.searchParams.get('att') === '1') return attSet(env, L.co, emp, body);
    if (url.searchParams.get('ann') === '1') return annRead(env, L.co, who.id, who.br, str(body.id, 12));
    if (url.searchParams.get('swap') === '1') {
      if (body.id && body.cancel) return swapDecide(env, L.co, str(body.id, 12), false, who.name, 'x', who.id);
      if (body.id) return swapDecide(env, L.co, str(body.id, 12), !!body.ok, who.name, 'peer', who.id);
      return swapNew(env, L.co, emp, body);
    }
    if (body.cancel) { const RQ = await reqList(env, L.co), r = RQ.find((x) => x.id === str(body.cancel, 12) && x.e === who.id); if (!r || !(r.st === 'mgr' || r.st === 'adm')) return json({ error: 'Already decided' }, 409); r.st = 'x'; r.xat = Date.now(); await reqSave(env, L.co, RQ); return json({ ok: true }); }
    return reqNew(env, L.co, emp, body);
  }
  const today = kwDay(), lo = addDays(today, -7), hi = addDays(today, 14);
  const [rows, lv, brs, hol, prof] = await Promise.all([
    env.DB.prepare('SELECT d, br, s, t, s2, t2, off, n FROM stf_sched WHERE co=? AND e=? AND d >= ? AND d <= ?').bind(L.co, L.e, lo, hi).all(),
    env.DB.prepare(`SELECT k, d1, d2 FROM hr_leave WHERE co=? AND e=? AND st='ok' AND d2 >= ? AND d1 <= ?`).bind(L.co, L.e, lo, hi).all(),
    branches(env, L.co), holidays(env, L.co),
    env.DB.prepare('SELECT v FROM stf_prof WHERE co=? AND e=?').bind(L.co, L.e).first(),
  ]);
  let p = {}; try { p = JSON.parse((prof && prof.v) || '{}') || {}; } catch (e) {}
  const bn = Object.fromEntries(brs.map((x) => [x.id, x.name])), by = Object.fromEntries(rows.results.map((r) => [r.d, r]));
  // 🧮 balance now (extra hours, pending offs, annual leave left) and approved leave-plan periods
  const PLAN = await lpApproved(env, L.co), plans = (PLAN[L.e] || []).filter(([, b]) => b >= today).sort();
  const emp = await env.DB.prepare('SELECT id, wo, hrs FROM stf_emp WHERE co=? AND id=?').bind(L.co, L.e).first(), rb = (await runBal(env, L.co, [emp], today))[L.e] || {};
  let cfg = {}; try { cfg = JSON.parse((await kvGet(env, `v2:co:${L.co}:hrcfg`)) || '{}') || {}; } catch (e) {}
  const annualDef = Number.isFinite(+cfg.annualDays) && cfg.annualDays !== '' && cfg.annualDays != null ? +cfg.annualDays : 30;
  let hb = {}; try { hb = JSON.parse(((await env.DB.prepare('SELECT v FROM hr_bal WHERE co=? AND e=?').bind(L.co, L.e).first().catch(() => null)) || {}).v || '{}') || {}; } catch (e) {}
  const used = +(((await env.DB.prepare("SELECT COALESCE(SUM(days),0) n FROM hr_leave WHERE co=? AND e=? AND k='annual' AND st='ok' AND substr(d1,1,4)=?").bind(L.co, L.e, today.slice(0, 4)).first().catch(() => null)) || {}).n || 0);
  const RQ = await reqList(env, L.co), SW = await swapList(env, L.co), AL = await annualLeft(env, L.co, L.e, today.slice(0, 4), RQ), OF = await offFree(env, L.co, emp, RQ);
  const bal = { hrs: rb.hrs ?? (+emp.hrs || 0), wo: rb.wo ?? (+emp.wo || 0), ...(rb.mo != null ? { mo: rb.mo, moT: rb.moT, moN: rb.moN } : {}), annual: AL.left, annualFree: AL.free, woFree: OF.free }; void used; void hb; void annualDef;
  // 🔁 colleagues in the branch and their days ahead (to pick a swap), my requests and swaps
  const mates = (await env.DB.prepare('SELECT id, name FROM stf_emp WHERE co=? AND br=? AND act=1 AND id<>? ORDER BY ord, name').bind(L.co, who.br, L.e).all()).results;
  const mrows = (await env.DB.prepare('SELECT e, d, br, s, t, s2, t2, off, n FROM stf_sched WHERE co=? AND br=? AND d>? AND d<=?').bind(L.co, who.br, today, addDays(today, 14)).all()).results.map((r) => ({ e: r.e, d: r.d, txt: rowTxt(r), off: r.off ? 1 : 0 }));
  const nmOf = Object.fromEntries(mates.map((m) => [m.id, m.name])); nmOf[L.e] = who.name;
  const reqs = RQ.filter((r) => r.e === L.e).slice(-20).reverse();
  const swaps = SW.filter((s) => (s.a === L.e || s.b === L.e) && (s.st === 'peer' || s.st === 'mgr' || s.d >= addDays(today, -14))).slice(-20).reverse().map((s) => ({ ...s, an: nmOf[s.a] || '', bn: nmOf[s.b] || '' }));
  const days = []; for (let d = lo; d <= hi; d = addDays(d, 1)) {
    const r = by[d], l = lv.results.find((x) => x.d1 <= d && x.d2 >= d) || (planOn(PLAN, L.e, d) && !(r && (r.off || r.s)) ? { k: 'annual' } : null);
    days.push({ d, holiday: hol[d] || '', leave: l ? l.k : '', row: r ? { s: r.s || '', t: r.t || '', s2: r.s2 || '', t2: r.t2 || '', off: r.off ? 1 : 0, n: r.n || '' } : null, at: r && r.br && r.br !== who.br ? bn[r.br] || '' : '' });
  }
  let brand = {}; try { brand = JSON.parse((await kvGet(env, `co:${L.co}:brand`)) || '{}') || {}; } catch (e) {}
  return json({ name: who.name, code: who.code || '', job: who.job || '', branch: bn[who.br] || '', today, days, wod: Number.isInteger(p.wod) ? p.wod : null, co: String(brand.name || '').slice(0, 60), bal, plans, mates, mrows, reqs, swaps, me_id: L.e, att: await attGet(env, L.co, today, L.e), anns: await annFor(env, L.co, L.e, who.br), edit: await (async () => { const pt = await kvGet(env, `x:sched:pl:${L.co}:${L.e}`); return /^[A-Za-z0-9]{20}$/.test(pt) ? `/me/${tok}/branch` : ''; })() });   // ✏ a branch in charge also gets a button to their branch schedule link
}

// 🟢 each day's state for one branch (lo … hi): ok = everyone set, part = some, none = nobody yet (staff on leave do not count)
async function dayStatus(env, co, br, lo, hi) {
  await ensure(env);
  const [emps, rows, lv] = await Promise.all([
    env.DB.prepare(`SELECT e.id, p.v prof FROM stf_emp e LEFT JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1 AND e.br=?`).bind(co, br).all(),
    env.DB.prepare(`SELECT d, e FROM stf_sched WHERE co=? AND br=? AND d >= ? AND d <= ?`).bind(co, br, lo, hi).all(),
    env.DB.prepare(`SELECT e, d1, d2 FROM hr_leave WHERE co=? AND st='ok' AND d2 >= ? AND d1 <= ?`).bind(co, lo, hi).all(),
  ]);
  const away = {}; for (const e of emps.results) { try { const p = JSON.parse(e.prof || '{}') || {}; if (isDay(p.away)) away[e.id] = p.away; } catch (x) {} }
  const has = new Set(rows.results.map((r) => r.d + '|' + r.e)), out = {};
  for (let d = lo; d <= hi; d = addDays(d, 1)) {
    let need = 0, got = 0;
    for (const e of emps.results) {
      if ((away[e.id] && away[e.id] <= d) || lv.results.some((l) => l.e === e.id && l.d1 <= d && l.d2 >= d)) continue;
      need++; if (has.has(d + '|' + e.id)) got++;
    }
    out[d] = !need || got >= need ? 'ok' : got ? 'part' : 'none';
  }
  return out;
}

// 🃏 the link's preview card in WhatsApp: company logo + "Click here to open … schedule" (the page HTML only; no data, no phone binding)
const escH = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export async function linkPage(env, tok, page, origin) {
  let co = '', br = '';
  try {
    if (tok.length === 20) { const L = await plinkRec(env, tok); if (L) { co = L.co; const w = await env.DB.prepare('SELECT br FROM stf_emp WHERE co=? AND id=? AND act=1').bind(L.co, L.e).first(); br = (w && w.br) || ''; } }
    else { const L = await byToken(env, tok); if (L) co = L.co; }
  } catch (e) {}
  let name = '', brName = '', logo = false;
  if (co) {
    try { const b = JSON.parse((await kvGet(env, `co:${co}:brand`)) || '{}') || {}; name = String(b.name || '').slice(0, 60); logo = /^data:image\/(png|jpe?g|webp);base64,/.test(b.logo || ''); } catch (e) {}
    if (br) { const b = (await branches(env, co)).find((x) => x.id === br); brName = (b && b.name) || ''; }
  }
  const title = `👉 Click here to open ${brName ? brName + ' ' : 'your branch '}schedule`;
  const desc = `${name ? name + ' · ' : ''}Daily staff schedule`;
  const sig = tok.length === 20 ? await kvGet(env, `x:sched:cardsig:${tok}`) : '';
  const img = sig ? `${origin}/api/x/sched-card/${tok}?v=${encodeURIComponent(sig.slice(0, 12))}` : logo ? `${origin}/api/x/sched-logo/${tok}` : `${origin}/ms-logo.png`;
  const meta = `<title>${escH(brName ? brName + ' — Daily schedule' : 'Daily schedule')}</title>
<meta property="og:type" content="website"><meta property="og:title" content="${escH(title)}"><meta property="og:description" content="${escH(desc)}">
<meta property="og:image" content="${escH(img)}">${sig ? '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">' : '<meta property="og:image:width" content="256"><meta property="og:image:height" content="256"><meta name="twitter:card" content="summary">'}`;
  return page.replace('<title>Daily schedule</title>', meta);
}
// 🎴 the designed card (drawn in the office's browser, stored per personal link)
export async function linkCard(env, tok) {
  const v = /^[A-Za-z0-9]{20}$/.test(tok) ? await kvGet(env, `x:sched:card:${tok}`) : '';
  if (!v) return new Response('', { status: 404 });
  const bin = Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { 'Content-Type': v.startsWith('/9j/') ? 'image/jpeg' : 'image/png', 'Cache-Control': 'public, max-age=3600' } });
}
export async function linkLogo(env, tok) {
  const L = tok.length === 20 ? await plinkRec(env, tok) : await byToken(env, tok);
  if (!L) return new Response('', { status: 404 });
  let b = {}; try { b = JSON.parse((await kvGet(env, `co:${L.co}:brand`)) || '{}') || {}; } catch (e) {}
  const m = /^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/.exec(b.logo || '');
  if (!m) return Response.redirect('https://' + 'ms-rate.pages.dev/ms-logo.png', 302);
  const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { 'Content-Type': m[1], 'Cache-Control': 'public, max-age=86400' } });
}

// 🏷 the company's own name and logo (Settings → brand) for the link page and its picture
export async function linkBrand(env, tok) {
  const L = tok.length === 20 ? await plinkRec(env, tok) : await byToken(env, tok);
  if (!L) return json({}, 404);
  let b = {}; try { b = JSON.parse((await kvGet(env, `co:${L.co}:brand`)) || '{}') || {}; } catch (e) {}
  const logo = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/.test(b.logo || '') ? b.logo : '';
  return new Response(JSON.stringify({ name: String(b.name || '').slice(0, 60), sub: String(b.sub || '').slice(0, 80), logo }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=600' } });
}

// 🔗 the one link (no sign-in): GET ?br=&d= with the branch PIN, POST the hours. Days allowed: yesterday … 14 days ahead
export async function publicApi(env, req, url, tok) {
  // the one link for every branch (with PINs) is switched off: each branch in charge has their own link now
  return json({ error: 'This link is not used any more. Ask the office for your own link.', lock: 1 }, 410);
  const L = await byToken(env, tok);
  if (!L) return json({ error: 'This link is not valid any more. Ask the office for the new one.' }, 404);
  const brs = await branches(env, L.co);
  const br = str(url.searchParams.get('br'), 20);
  if (!br) return json({ branches: brs, shifts: SHIFTS, today: kwDay() });
  const b = brs.find((x) => x.id === br);
  if (!b) return json({ error: 'Branch not found.' }, 404);
  const pc = await pinOk(env, L.co, br, str(req.headers.get('X-Pin'), 8));
  if (pc === 'locked') return json({ error: 'Too many wrong PINs. Try again in 15 minutes.', pin: 1 }, 429);
  if (pc !== 'ok') return json({ error: 'Wrong PIN for this branch.', pin: 1 }, 403);
  const today = kwDay(), d = isDay(url.searchParams.get('d')) ? url.searchParams.get('d') : today;
  if (d < addDays(today, req.method === 'POST' ? -1 : -8) || d > addDays(today, 14)) return json({ error: 'Pick a day from yesterday to two weeks ahead.' }, 400);
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const by = str(body.by, 40);
    if (!by) return json({ error: 'Write your name first.' }, 400);
    return saveDays(env, L.co, d, body.days, br, body.rows, by + ' (link)', addDays(today, -1), addDays(today, 14));
  }
  const sheet = await day(env, L.co, d, br);
  sheet.staff.forEach((e) => { delete e.br; });
  const cfg = (await brCfgAll(env, L.co))[br] || {};
  return json({ ...sheet, branch: b.name, shifts: shiftsOf(cfg), cfg, min: addDays(today, -1), max: addDays(today, 14), status: await dayStatus(env, L.co, br, addDays(today, -1), addDays(today, 14)) });
}

// 🗂 inside the system (Team → Daily schedule): every branch for a day, links, and edits
export async function adminApi(env, req, url, me, act) {
  const brs = await branches(env, me.co);
  if (req.method === 'GET' && act === 'range') {
    // 👁 View schedule: every day from ?from= to ?to= (at most 31), each person's hours, leave and note, with their phone
    const today = kwDay(), from = isDay(url.searchParams.get('from')) ? url.searchParams.get('from') : today;
    let to = isDay(url.searchParams.get('to')) ? url.searchParams.get('to') : from; if (to < from) to = from; if (to > addDays(from, 30)) to = addDays(from, 30);
    const days = []; for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
    const sheets = await Promise.all(days.map((d) => day(env, me.co, d, '')));
    const ph = await env.DB.prepare('SELECT id, phone FROM stf_emp WHERE co=? AND act=1').bind(me.co).all();
    const phone = {}; for (const r of ph.results) phone[r.id] = r.phone || '';
    const people = new Map(), cells = {};
    sheets.forEach((s, i) => s.staff.forEach((e) => {
      if (!people.has(e.id)) people.set(e.id, { id: e.id, code: e.code, name: e.name, br: e.br, job: e.job, phone: phone[e.id] || '', wo: e.wo, hrs: e.hrs });
      const r = e.row, c = e.leave ? { lv: e.leave.k || 'leave' } : r ? { s: r.s, t: r.t, s2: r.s2, t2: r.t2, off: r.off, n: r.n } : null;
      if (c && e.at && e.at !== e.br) c.at = e.at;
      if (c) (cells[e.id] = cells[e.id] || {})[days[i]] = c;
    }));
    { const ps = [...people.values()], rbal = await runBal(env, me.co, ps, today); ps.forEach((p) => { const o = rbal[p.id]; if (o) { p.wo = o.wo; p.hrs = o.hrs; if (o.mo != null) { p.mo = o.mo; p.moT = o.moT; p.moN = o.moN; p.n = o.n; } } }); }
    const keys = {}; sheets.forEach((s, i) => { if (Object.keys(s.keys || {}).length) keys[days[i]] = s.keys; });
    return json({ days, today, branches: brs, people: [...people.values()], cells, keys });
  }
  if (act === 'lp') return req.method === 'POST' ? lpAdminPost(env, req, me, brs) : lpAll(env, me.co, brs, me);
  if (act === 'ann') {
    // 📢 announcements: write one (all or some branches), take it down, and see who read it
    if (req.method === 'POST') {
      if (!me.edit) return json({ error: 'Not allowed' }, 403);
      const b = await req.json().catch(() => ({})), A = await annList(env, me.co);
      if (b.del) { const a = A.find((x) => x.id === str(b.del, 12)); if (a) { a.del = Date.now(); a.delBy = me.name; } }
      else { const txt = String(b.txt || '').replace(/\r/g, '').trim().slice(0, 1000); if (!txt) return json({ error: 'Write the announcement' }, 400);
        const brIds = (Array.isArray(b.brs) ? b.brs : []).map((x) => str(x, 20)).filter((x) => brs.some((y) => y.id === x));
        A.push({ id: token(10), txt, brs: brIds, at: Date.now(), by: me.name }); }
      await kvSet(env, `x:ann:${me.co}`, JSON.stringify(A.slice(-300))).run();
      await audit(env, me.co, me.name, 'ann', '', b.del ? `Took down an announcement` : `Announcement: ${String(b.txt || '').trim().slice(0, 140)}`); return json({ ok: true });
    }
    const A = (await annList(env, me.co)).filter((a) => !a.del && a.at > Date.now() - 60 * 864e5).slice(-20).reverse();
    const emps = (await env.DB.prepare('SELECT id, code, name, br, phone FROM stf_emp WHERE co=? AND act=1').bind(me.co).all()).results;
    const out = [];
    for (const a of A) {
      const pre = `x:annr:${me.co}:${a.id}:`, rd = new Set((await env.DB.prepare('SELECT k FROM kv WHERE k >= ? AND k < ?').bind(pre, pre + '\uffff').all()).results.map((x) => x.k.slice(pre.length)));
      const who = emps.filter((e) => !a.brs.length || a.brs.includes(e.br));
      out.push({ ...a, total: who.length, read: who.filter((e) => rd.has(e.id)).length, unread: who.filter((e) => !rd.has(e.id)).map((e) => ({ id: e.id, code: e.code, name: e.name, br: e.br, phone: e.phone || '' })) });
    }
    return json({ list: out, branches: brs, edit: !!me.edit });
  }
  if (req.method === 'GET' && act === 'att') {
    // 🕘 attendance for a day: everyone with hours that day, their check-in/out and how far they were from the branch
    const d = isDay(url.searchParams.get('d') || '') ? url.searchParams.get('d') : kwDay();
    let cfg = {}; try { cfg = JSON.parse((await kvGet(env, `v2:co:${me.co}:hrcfg`)) || '{}') || {}; } catch (e) {}
    const [rows, emps, recs, users] = await Promise.all([
      env.DB.prepare("SELECT e, br, s, t, s2, t2 FROM stf_sched WHERE co=? AND d=? AND off=0 AND s<>''").bind(me.co, d).all(),
      env.DB.prepare('SELECT id, code, name, br FROM stf_emp WHERE co=?').bind(me.co).all(),
      env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:att:${me.co}:${d}:`, `x:att:${me.co}:${d}:\uffff`).all(),
      env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:attu:${me.co}:`, `x:attu:${me.co}:\uffff`).all(),
    ]);
    const U = Object.fromEntries(users.results.map((x) => [x.k.split(':').pop(), +x.v || 0])), dayEnd = Date.parse(d + 'T00:00:00Z') - 3 * 3600e3 + 864e5;
    const nm = Object.fromEntries(emps.results.map((e) => [e.id, e])), A = {}; for (const r of recs.results) { try { A[r.k.split(':').pop()] = JSON.parse(r.v); } catch (e) {} }
    const C = await brCfgAll(env, me.co);
    const list = rows.results.map((r) => ({ e: r.e, name: (nm[r.e] || {}).name || r.e, code: (nm[r.e] || {}).code || '', br: r.br, s: r.s, t: r.t, s2: r.s2, t2: r.t2, att: A[r.e] || null, user: !!U[r.e] && U[r.e] < dayEnd, brLoc: Number.isFinite((C[r.br] || {}).lat) }));
    return json({ d, today: kwDay(), now: Date.now(), grace: Number.isFinite(+cfg.lateGraceMin) && cfg.lateGraceMin !== '' && cfg.lateGraceMin != null ? +cfg.lateGraceMin : 10, branches: brs, list });
  }
  if (act === 'estat') {
    // 📱 sending everyone their own link: who has a phone, when it was sent (x:sched:es) and last opened (x:sched:eo)
    if (req.method === 'POST') { const body = await req.json().catch(() => ({})), ids = (Array.isArray(body.sent) ? body.sent : [body.sent]).map((x) => str(x, 20)).filter(Boolean).slice(0, 50); const now = String(Date.now());
      if (ids.length) await env.DB.batch(ids.map((id) => kvSet(env, `x:sched:es:${me.co}:${id}`, now))); return json({ ok: true }); }
    const [emps, es, eo] = await Promise.all([
      env.DB.prepare('SELECT id, code, name, br, phone FROM stf_emp WHERE co=? AND act=1 ORDER BY ord, name').bind(me.co).all(),
      env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:sched:es:${me.co}:`, `x:sched:es:${me.co}:\uffff`).all(),
      env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:sched:eo:${me.co}:`, `x:sched:eo:${me.co}:\uffff`).all(),
    ]);
    const M = (r) => Object.fromEntries(r.results.map((x) => [x.k.split(':').pop(), +x.v || 0])), S = M(es), O = M(eo);
    return json({ list: emps.results.map((e) => ({ id: e.id, code: e.code || '', name: e.name || '', br: e.br || '', phone: e.phone || '', sent: S[e.id] || 0, open: O[e.id] || 0 })), branches: brs });
  }
  if (req.method === 'POST' && act === 'phones') {
    // 📞 many phone numbers at once (pasted from Excel): { rows: [{ code, phone }] } · Kuwait numbers, 8 digits
    if (!me.edit) return json({ error: 'Not allowed' }, 403);
    const body = await req.json().catch(() => ({})), rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 1000), now = Date.now(), st = [];
    for (const r of rows) { let p = String(r.phone || '').replace(/\D/g, ''); if (p.startsWith('00')) p = p.slice(2); if (p.length === 11 && p.startsWith('965')) p = p.slice(3); if (!/^[24569]\d{7}$/.test(p)) continue;
      const c = String(r.code || '').trim(); if (!c) continue; st.push(env.DB.prepare('UPDATE stf_emp SET phone=?, at=? WHERE co=? AND code=?').bind(p, now, me.co, c)); }
    let n = 0; for (let i = 0; i < st.length; i += 80) { const rs = await env.DB.batch(st.slice(i, i + 80)); n += rs.reduce((s, x) => s + ((x.meta && x.meta.changes) || 0), 0); }
    if (n) await audit(env, me.co, me.name, 'import', '', `Imported ${n} phone numbers`);
    return json({ ok: true, saved: n });
  }
  if (req.method === 'POST' && act === 'docs') {
    // 🪪 many document dates at once (pasted from Excel): { rows: [{ code, civilExp, resExp, passportExp, contractExp }] } · empty = leave as it is
    if (!me.edit) return json({ error: 'Not allowed' }, 403);
    const body = await req.json().catch(() => ({})), rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 1000), emps = (await env.DB.prepare('SELECT id, code FROM stf_emp WHERE co=?').bind(me.co).all()).results;
    const byCode = Object.fromEntries(emps.map((e) => [String(e.code || '').trim(), e.id])), st = [], now = Date.now(); let n = 0;
    for (const r of rows) { const id = byCode[String(r.code || '').trim()]; if (!id) continue; const K = DOCS.map(([k]) => k).filter((k) => isDay(r[k] || '')); if (!K.length) continue; n++;
      st.push(env.DB.prepare(`INSERT INTO stf_prof (co, e, v, "by", at) VALUES (?, ?, '{}', ?, ?) ON CONFLICT (co, e) DO NOTHING`).bind(me.co, id, me.name, now));
      st.push(env.DB.prepare(`UPDATE stf_prof SET v = json_set(CASE WHEN json_valid(v) THEN v ELSE '{}' END, ${K.map((k) => `'$.${k}', ?`).join(', ')}), "by" = ?, at = ? WHERE co=? AND e=?`).bind(...K.map((k) => r[k]), me.name, now, me.co, id)); }
    for (let i = 0; i < st.length; i += 80) await env.DB.batch(st.slice(i, i + 80));
    if (n) await audit(env, me.co, me.name, 'import', '', `Imported document dates for ${n} staff`);
    return json({ ok: true, saved: n });
  }
  if (act === 'desk') {
    // 🧭 Admin desk: ?v=overview | approvals | managers | log  · POST { kind, id|br, ok } approves or turns down (admin only)
    await ensure(env);
    const today = kwDay(), v = url.searchParams.get('v') || 'overview', bn = Object.fromEntries(brs.map((b) => [b.id, b.name]));
    const emps = (await env.DB.prepare('SELECT id, code, name, br, job, phone FROM stf_emp WHERE co=? AND act=1').bind(me.co).all()).results, EM = Object.fromEntries(emps.map((e) => [e.id, e]));
    const nmOf = (id) => String((EM[id] || {}).name || id).toLowerCase().replace(/(^|[\s(.-])([a-z])/g, (m, a, c) => a + c.toUpperCase());
    if (req.method === 'POST') {
      if (!me.admin) return json({ error: 'Only the admin can do this' }, 403);
      const b = await req.json().catch(() => ({})), ok = !!b.ok, id = str(b.id, 12);
      if (b.kind === 'auto') { const c = cleanAuto(b.cfg); await kvSet(env, `x:sched:auto:${me.co}`, JSON.stringify(c)).run();
        const on = [c.off && c.off.on && `Off up to ${c.off.max} day(s)`, c.annual && c.annual.on && `annual leave up to ${c.annual.max} days`, c.conv && c.conv.on && `conversions up to ${c.conv.maxH}h`].filter(Boolean);
        await audit(env, me.co, me.name, 'settings', '', on.length ? `Auto-approval: ${on.join(', ')}${c.min ? ' (branch keeps its minimum)' : ''}` : 'Auto-approval turned off'); return json({ ok: true, cfg: c }); }
      let r;
      if (b.kind === 'req') r = await reqDecide(env, me.co, id, ok, me.name, 'adm');
      else if (b.kind === 'conv') r = await convDecide(env, me.co, id, ok, me.name, 'adm');
      else if (b.kind === 'swap') r = await swapDecide(env, me.co, id, ok, me.name + ' (admin)', 'mgr', '', '');
      else if (b.kind === 'lp') {
        const br = str(b.br, 20); if (!brs.some((x) => x.id === br)) return json({ error: 'Branch not found.' }, 400);
        const rec = await lpRec(env, me.co, LP_YEAR, br); if (!Object.keys(rec.rows || {}).length) return json({ error: 'This branch has not sent its plan yet.' }, 400);
        if (!ok) return json({ error: 'Open the plan to change it.' }, 400);
        rec.ok = { by: me.name, at: new Date().toISOString() };
        await kvSet(env, `x:lp:${me.co}:${LP_YEAR}:${br}`, JSON.stringify({ rows: {}, ...rec })).run(); r = json({ ok: true });
      } else return json({ error: 'Unknown' }, 400);
      return r; // each one keeps who decided and when, and the Log tab reads it from there
    }
    const [RQ, CV, SW, LPr] = await Promise.all([reqList(env, me.co), convList(env, me.co), swapList(env, me.co), env.DB.prepare('SELECT k, v FROM kv WHERE k LIKE ?').bind(`x:lp:${me.co}:${LP_YEAR}:%`).all().then((r) => r.results).catch(() => [])]);
    const LP = {}; for (const r of LPr) { try { LP[r.k.split(':').pop()] = JSON.parse(r.v); } catch (x) {} }
    const approvals = () => {
      const out = [];
      for (const r of RQ) if (r.st === 'adm') out.push({ kind: 'req', id: r.id, e: r.e, name: nmOf(r.e), br: r.br, k: r.k, d1: r.d1, d2: r.d2, days: r.days, n: r.n || '', at: r.at, mgr: r.mgr || null });
      for (const c of CV) if (c.st === 'adm') out.push({ kind: 'conv', id: c.id, e: c.e, name: nmOf(c.e), br: c.br, k: c.k, h: c.h, days: c.days, n: c.n || '', at: c.at, mgr: c.mgr || null });
      for (const s of SW) if (s.st === 'mgr') out.push({ kind: 'swap', id: s.id, e: s.a, name: nmOf(s.a), with: nmOf(s.b), br: s.br, d1: s.d, at: s.at, peer: s.peer || null });
      for (const [br, x] of Object.entries(LP)) if (Object.keys(x.rows || {}).length && !x.ok) out.push({ kind: 'lp', br, name: bn[br] || br, n: Object.values(x.rows).filter((y) => (y.p || []).length || y.no).length, staff: emps.filter((e) => e.br === br).length, at: Date.parse(x.at || '') || 0, by: x.by || '' });
      return out.sort((a, b) => (a.at || 0) - (b.at || 0));
    };
    if (v === 'approvals') {
      const waitMgr = RQ.filter((r) => r.st === 'mgr').length + CV.filter((c) => c.st === 'mgr').length + SW.filter((s) => s.st === 'peer').length;
      return json({ list: approvals(), waitMgr, admin: !!me.admin, branches: brs, auto: await autoCfg(env, me.co),
        autoN: RQ.filter((r) => r.adm && r.adm.by === 'Auto (rule)' && r.adm.at > Date.now() - 30 * 864e5).length + CV.filter((c) => c.adm && c.adm.by === 'Auto (rule)' && c.adm.at > Date.now() - 30 * 864e5).length });
    }
    if (v === 'overview') {
      const tm = addDays(today, 1), d30 = addDays(today, 30);
      const [rowsT, lvT, prof, eo, users, atts, hrw] = await Promise.all([
        env.DB.prepare('SELECT e, br FROM stf_sched WHERE co=? AND d=?').bind(me.co, tm).all().then((r) => r.results),
        env.DB.prepare("SELECT e FROM hr_leave WHERE co=? AND st='ok' AND d1<=? AND d2>=?").bind(me.co, tm, tm).all().then((r) => r.results).catch(() => []),
        env.DB.prepare('SELECT e, v FROM stf_prof WHERE co=?').bind(me.co).all().then((r) => r.results),
        env.DB.prepare('SELECT k FROM kv WHERE k >= ? AND k < ?').bind(`x:sched:eo:${me.co}:`, `x:sched:eo:${me.co}:\uffff`).all().then((r) => new Set(r.results.map((x) => x.k.split(':').pop()))),
        env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:attu:${me.co}:`, `x:attu:${me.co}:\uffff`).all().then((r) => Object.fromEntries(r.results.map((x) => [x.k.split(':').pop(), +x.v || 0]))),
        env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:att:${me.co}:${today}:`, `x:att:${me.co}:${today}:\uffff`).all().then((r) => Object.fromEntries(r.results.map((x) => { try { return [x.k.split(':').pop(), JSON.parse(x.v)]; } catch (e) { return [x.k, {}]; } }))),
        env.DB.prepare("SELECT (SELECT COUNT(*) FROM hr_leave WHERE co=?1 AND coalesce(st,'') NOT IN ('ok','no','del','cancel','x','done')) + (SELECT COUNT(*) FROM hr_ereq WHERE co=?1 AND coalesce(st,'') NOT IN ('ok','no','del','cancel','x','done')) + (SELECT COUNT(*) FROM hr_req WHERE co=?1 AND coalesce(st,'') NOT IN ('ok','no','del','cancel','x','done')) n").bind(me.co).first().catch(() => null),
      ]);
      const PLAN = await lpApproved(env, me.co), away = new Set(lvT.map((x) => x.e)), P = {}; for (const r of prof) { try { P[r.e] = JSON.parse(r.v || '{}') || {}; } catch (x) {} }
      const setT = new Set(rowsT.map((r) => r.e));
      const notFilled = brs.map((b) => { const need = emps.filter((e) => e.br === b.id && !away.has(e.id) && !planOn(PLAN, e.id, tm) && !(isDay(P[e.id]?.away) && P[e.id].away <= tm)); const done = need.filter((e) => setT.has(e.id)).length; return { br: b.id, name: b.name, need: need.length, done }; }).filter((x) => x.need && x.done < x.need);
      const docs = []; for (const e of emps) { const p = P[e.id] || {}; for (const [k, l] of DOCS) if (isDay(p[k]) && p[k] <= d30) docs.push({ e: e.id, name: e.name, br: e.br, what: l, d: p[k] }); }
      docs.sort((a, b) => (a.d < b.d ? -1 : 1));
      // 🕘 today: late and not arrived (only staff who have used check-in before today)
      let cfg = {}; try { cfg = JSON.parse((await kvGet(env, `v2:co:${me.co}:hrcfg`)) || '{}') || {}; } catch (x) {}
      const grace = Number.isFinite(+cfg.lateGraceMin) && cfg.lateGraceMin !== '' && cfg.lateGraceMin != null ? +cfg.lateGraceMin : 10;
      const rowsN = (await env.DB.prepare("SELECT e, br, s FROM stf_sched WHERE co=? AND d=? AND off=0 AND s<>''").bind(me.co, today).all()).results;
      const hm = (ms) => { const s = new Date(ms + 3 * 3600e3).toISOString(); return +s.slice(11, 13) * 60 + +s.slice(14, 16); }, mm = (s) => +s.slice(0, 2) * 60 + +s.slice(3), nowM = hm(Date.now()), d0 = Date.parse(today + 'T00:00:00+03:00');
      const late = [], miss = [];
      for (const r of rowsN) { const a = atts[r.e]; if (a && a.in) { const l = hm(a.in) - mm(r.s); if (l > grace) late.push({ e: r.e, name: nmOf(r.e), br: r.br, m: l }); } else if (users[r.e] && users[r.e] < d0 && nowM > mm(r.s) + 30) miss.push({ e: r.e, name: nmOf(r.e), br: r.br, s: r.s, phone: (EM[r.e] || {}).phone || '' }); }
      const noPhone = emps.filter((e) => !String(e.phone || '').replace(/\D/g, '')).length, notOpened = emps.filter((e) => String(e.phone || '').replace(/\D/g, '') && !eo.has(e.id)).length;
      const A = approvals();
      return json({ today, tm, approvals: { n: A.length, req: A.filter((x) => x.kind === 'req').length, conv: A.filter((x) => x.kind === 'conv').length, swap: A.filter((x) => x.kind === 'swap').length, lp: A.filter((x) => x.kind === 'lp').length, hr: +((hrw || {}).n || 0) },
        notFilled, docs: docs.slice(0, 40), docsN: docs.length, ended: docs.filter((x) => x.d < today).length, late, miss, noPhone, notOpened, staff: emps.length, branches: brs });
    }
    if (v === 'managers') {
      // 👔 each branch: its in-charge, schedule filled before the day (last 14 days), how fast requests are answered, announcements read
      // ?m=YYYY-MM: that month (up to yesterday); otherwise the last 14 days
      const mq = /^\d{4}-\d{2}$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : '';
      const lo = mq ? mq + '-01' : addDays(today, -14), mEnd = mq ? addDays(addDays(mq + '-28', 4).slice(0, 7) + '-01', 0) : today, hi = mEnd < today ? mEnd : today;
      const d0 = (d) => Date.parse(d + 'T00:00:00+03:00'), tm = addDays(today, 1);
      const [logs, rows, AN, CF, tmS] = await Promise.all([
        env.DB.prepare('SELECT d, e, MIN(at) at FROM stf_sched_log WHERE co=? AND d>=? AND d<? GROUP BY d, e').bind(me.co, lo, hi).all().then((r) => r.results),
        env.DB.prepare('SELECT d, e, br, s, t, s2, t2, off FROM stf_sched WHERE co=? AND d>=? AND d<?').bind(me.co, lo, hi).all().then((r) => r.results),
        annList(env, me.co), brCfgAll(env, me.co), day(env, me.co, tm, ''),
      ]);
      const first = {}; for (const r of logs) first[r.d + ':' + r.e] = r.at;
      const out = [];
      const live = AN.filter((a) => !a.del && a.at > Date.now() - 60 * 864e5);
      const bis = emps.filter((e) => /^(Branch In charge|BI)$/i.test(e.job || ''));
      const reads = live.length && bis.length ? new Set((await env.DB.prepare(`SELECT k FROM kv WHERE k IN (${live.flatMap((a) => bis.map(() => '?')).join(',')})`).bind(...live.flatMap((a) => bis.map((x) => `x:annr:${me.co}:${a.id}:${x.id}`))).all()).results.map((x) => x.k)) : new Set();
      for (const b of brs) {
        const staff = emps.filter((e) => e.br === b.id); if (!staff.length) continue;
        let days = 0, onTime = 0, empty = 0, gapM = 0, lowM = 0, okD = 0;
        for (let d = lo; d < hi; d = addDays(d, 1)) {
          const R = rows.filter((r) => r.d === d && (r.br === b.id || (!r.br && (EM[r.e] || {}).br === b.id)));
          if (!R.length) { empty++; days++; continue; } days++;
          const f = Math.min(...R.map((r) => first[d + ':' + r.e] || Infinity)); if (f < d0(d)) onTime++;
          const c = covDay(R, CF[b.id] || {}); gapM += c.gap; lowM += c.low; if (!c.gap && !c.low) okD++;
        }
        const tmNeed = tmS.staff.filter((e) => (e.at ? e.at === b.id : e.br === b.id) && !e.leave), tmLeft = tmNeed.filter((e) => !e.row).length;
        const mine = RQ.filter((r) => r.br === b.id && r.mgr && r.mgr.at && r.at), resp = mine.length ? mine.reduce((s, r) => s + (r.mgr.at - r.at), 0) / mine.length / 36e5 : null;
        const waiting = RQ.filter((r) => r.br === b.id && r.st === 'mgr').length + SW.filter((s) => s.br === b.id && s.st === 'mgr').length + CV.filter((c) => c.br === b.id && c.st === 'mgr').length;
        const mg = bis.filter((x) => x.br === b.id), annT = live.filter((a) => !a.brs || !a.brs.length || a.brs.includes(b.id));
        const annR = mg.length && annT.length ? annT.filter((a) => mg.some((x) => reads.has(`x:annr:${me.co}:${a.id}:${x.id}`))).length : null;
        { const OFF = await offMap(env, me.co); for (let i = mg.length - 1; i >= 0; i--) if (OFF[mg[i].id]) mg.splice(i, 1); }
        const links = await Promise.all(mg.map((x) => plinkOf(env, me.co, x.id, false).catch(() => '')));
        { const live = subLive(await subList(env, me.co)).filter((s) => s.br === b.id); for (const s of live) { const i = mg.findIndex((x) => x.id === s.mgr); if (i >= 0) { mg.splice(i, 1); links.splice(i, 1); } const w = await env.DB.prepare('SELECT id, name, phone FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, s.sub).first(); if (w && !mg.some((x) => x.id === w.id)) { mg.unshift(w); links.unshift(await plinkOf(env, me.co, w.id, false)); } } }
        out.push({ br: b.id, name: b.name, mgrs: mg.map((x, i) => ({ id: x.id, name: x.name, phone: x.phone || '', plink: links[i] || '' })), staff: staff.length, days, onTime, empty, gapH: Math.round(gapM / 6) / 10, lowH: Math.round(lowM / 6) / 10, okD, tmLeft, tmNeed: tmNeed.length,
          annLeft: mg.length ? annT.filter((a) => !mg.some((x) => reads.has(`x:annr:${me.co}:${a.id}:${x.id}`))).map((a) => a.txt.slice(0, 60)) : [], resp: resp == null ? null : Math.round(resp * 10) / 10, answered: mine.length, waiting, annT: annT.length, annR, lp: LP[b.id] ? (LP[b.id].ok ? 'ok' : Object.keys(LP[b.id].rows || {}).length ? 'sent' : '') : '' });
      }
      return json({ from: lo, to: addDays(hi, -1), m: mq, today, tm, list: out });
    }
    if (v === 'cover') {
      // 🗺 the month for every branch: each day ok / under the minimum / hours with nobody / not set
      const mq = /^\d{4}-\d{2}$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : today.slice(0, 7);
      const lo = mq + '-01', hi = addDays(addDays(mq + '-28', 4).slice(0, 7) + '-01', 0), days = []; for (let d = lo; d < hi; d = addDays(d, 1)) days.push(d);
      const [rows, CF, HOL] = await Promise.all([env.DB.prepare('SELECT d, e, br, s, t, s2, t2, off FROM stf_sched WHERE co=? AND d>=? AND d<?').bind(me.co, lo, hi).all().then((r) => r.results), brCfgAll(env, me.co), holidays(env, me.co)]);
      const by = {}; for (const r of rows) { const b = r.br || (EM[r.e] || {}).br; if (!b) continue; ((by[b] = by[b] || {})[r.d] = by[b][r.d] || []).push(r); }
      const list = brs.filter((b) => emps.some((e) => e.br === b.id) || by[b.id]).map((b) => {
        const cfg = CF[b.id] || {};
        return { br: b.id, name: b.name, min: cfg.min || 0, open: cfg.open || '', close: cfg.close || '', days: days.map((d) => { const R = (by[b.id] || {})[d] || []; if (!R.length) return { st: 'none' };
          const c = covDay(R, cfg); return { st: c.gap ? 'gap' : c.low ? 'low' : 'ok', n: c.work, gap: c.gap, low: c.low }; }) };
      });
      return json({ m: mq, today, days, list, holidays: HOL });
    }
    if (v === 'log') {
      // 🗒 everything the admins and managers did (last 30 days): admin log + transfers/joins + approvals + schedule saves (grouped) + leave plan + month close + balances
      const lo = Date.now() - 30 * 864e5, items = [];
      const [au, hist, slog, locks, close] = await Promise.all([
        env.DB.prepare('SELECT at, "by", k, e, what FROM stf_audit WHERE co=? AND at>=? ORDER BY at DESC LIMIT 400').bind(me.co, lo).all().then((r) => r.results),
        env.DB.prepare('SELECT e, at, k, a, b, "by" FROM stf_hist WHERE co=? AND at>=? ORDER BY at DESC LIMIT 200').bind(me.co, lo).all().then((r) => r.results).catch(() => []),
        env.DB.prepare('SELECT l.d, l."by", MAX(l.at) at, COUNT(*) n, coalesce(s.br, e.br) br FROM stf_sched_log l LEFT JOIN stf_sched s ON s.co=l.co AND s.d=l.d AND s.e=l.e LEFT JOIN stf_emp e ON e.co=l.co AND e.id=l.e WHERE l.co=? AND l.at>=? GROUP BY l.d, l."by", coalesce(s.br, e.br), l.at / 600000 ORDER BY at DESC LIMIT 300').bind(me.co, lo).all().then((r) => r.results).catch(() => []),
        balLocks(env, me.co), closedMonths(env, me.co),
      ]);
      for (const x of au) items.push({ at: x.at, by: x.by, k: x.k, e: x.e, txt: x.what });
      const HK = { transfer: 'Moved', join: 'Joined', leave: 'Stopped' };
      for (const h of hist) items.push({ at: h.at, by: h.by, k: 'staff', e: h.e, txt: `${HK[h.k] || h.k}: ${nmOf(h.e)}${h.k === 'transfer' ? ` · ${bn[h.a] || h.a} → ${bn[h.b] || h.b}` : h.k === 'join' ? ' · ' + (bn[h.b] || '') : ''}` });
      for (const s of slog) items.push({ at: s.at, by: String(s.by || '').replace(/\s*\((link|swap|request|leave|draft)\)$/i, ''), k: /\(link\)/i.test(s.by || '') ? 'mgr' : 'sched', txt: `Schedule · ${bn[s.br] || s.br || '—'} · ${s.d.slice(8, 10)}/${s.d.slice(5, 7)} · ${s.n} change${s.n > 1 ? 's' : ''}${/\(draft\)/i.test(s.by || '') ? ' (draft)' : ''}`, br: s.br, d: s.d });
      const sig = (o, k, txt, e) => { if (o && o.at && o.at >= lo) items.push({ at: o.at, by: o.by, k, e, txt }); };
      for (const r of RQ) { sig(r.mgr, 'mgr', `${r.st === 'no' && !r.adm ? 'Turned down' : 'Agreed'} request · ${nmOf(r.e)} · ${r.k === 'off' ? 'Off' : 'Annual leave'} ${r.d1.slice(8, 10)}/${r.d1.slice(5, 7)}`, r.e); sig(r.adm, 'approve', `${r.st === 'ok' ? 'Approved' : 'Turned down'} request · ${nmOf(r.e)} · ${r.k === 'off' ? 'Off' : 'Annual leave'} ${r.d1.slice(8, 10)}/${r.d1.slice(5, 7)}`, r.e); }
      for (const c of CV) { sig(c.mgr, 'mgr', `Hours conversion · ${nmOf(c.e)} · ${c.h}h`, c.e); sig(c.adm, 'approve', `${c.st === 'no' ? 'Turned down' : 'Approved'} hours conversion · ${nmOf(c.e)} · ${c.h}h`, c.e); }
      for (const s of SW) sig(s.mgr, /\(admin\)$/.test(s.mgr && s.mgr.by || '') ? 'approve' : 'mgr', `${s.st === 'ok' ? 'Approved' : s.why === 'changed' ? 'Cancelled (the hours changed)' : 'Turned down'} shift swap · ${nmOf(s.a)} ↔ ${nmOf(s.b)} · ${s.d.slice(8, 10)}/${s.d.slice(5, 7)}`, s.a);
      for (const [br, x] of Object.entries(LP)) { const at = Date.parse(x.at || ''); if (at >= lo) items.push({ at, by: x.by, k: 'mgr', txt: `Leave plan ${LP_YEAR} sent · ${bn[br] || br}` }); const ok = x.ok && Date.parse(x.ok.at); if (ok >= lo) items.push({ at: ok, by: x.ok.by, k: 'approve', txt: `Approved leave plan · ${bn[br] || br}` });
        for (const ed of x.edits || []) { const a = Date.parse(ed.at); if (a >= lo) items.push({ at: a, by: ed.by, k: 'approve', txt: `Edited leave plan · ${bn[br] || br}` }); } }
      for (const [e, x] of Object.entries(locks)) if (x && x.at >= lo) items.push({ at: x.at, by: x.by, k: 'balance', e, txt: `Balance · ${nmOf(e)} · pending off ${x.wo0 ?? '—'} → ${x.wo} · extra hours ${x.hrs0 ?? '—'} → ${x.hrs}` });
      for (const [m, x] of Object.entries(close)) if (x && x.at >= lo) items.push({ at: x.at, by: x.by, k: 'settings', txt: `Closed the month ${m.slice(5)}/${m.slice(2, 4)}` });
      items.sort((a, b) => b.at - a.at);
      return json({ items: items.slice(0, 600), branches: brs });
    }
    return json({ error: 'Unknown view' }, 400);
  }
  if (act === 'draftwk') {
    // ✨ next week as a draft for several branches at once: empty days get last week's same-day shift, each person gets one weekly off
    // (their fixed off day if set, else the busiest day that stays at the minimum). GET ?from=&brs=a,b → preview · POST { from, brs } → saves
    if (req.method === 'POST' && !me.edit) return json({ error: 'No permission to edit' }, 403);
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const from = isDay(body.from || url.searchParams.get('from') || '') ? (body.from || url.searchParams.get('from')) : (() => { let d = addDays(kwDay(), 1); while (new Date(d + 'T00:00:00Z').getUTCDay() !== 6) d = addDays(d, 1); return d; })();
    const want = new Set((Array.isArray(body.brs) ? body.brs : String(url.searchParams.get('brs') || '').split(',')).map((x) => str(x, 20)).filter((x) => brs.some((b) => b.id === x)));
    const days = [...Array(7)].map((_, i) => addDays(from, i)), today = kwDay();
    const sheets = await Promise.all([...days, ...days.map((d) => addDays(d, -7))].map((d) => day(env, me.co, d, '')));
    const cur = sheets.slice(0, 7), prev = sheets.slice(7), C = await brCfgAll(env, me.co), out = [];
    const isWork = (r) => r && !r.off && r.s && r.t, key = (r) => `${r.s}-${r.t}-${r.s2 || ''}-${r.t2 || ''}`;
    for (const b of brs) {
      if (want.size && !want.has(b.id)) continue;
      const staff = cur[0].staff.filter((e) => e.br === b.id), need = +(C[b.id] || {}).min || 2, cells = {}, add = {};
      for (const e of staff) {
        cells[e.id] = {}; const cnt = {};
        prev.forEach((s) => { const x = s.staff.find((y) => y.id === e.id); if (x && isWork(x.row)) cnt[key(x.row)] = (cnt[key(x.row)] || 0) + 1; });
        const common = Object.entries(cnt).sort((a, z) => z[1] - a[1])[0];
        days.forEach((d, i) => {
          const x = cur[i].staff.find((y) => y.id === e.id) || {}, pv = (prev[i].staff.find((y) => y.id === e.id) || {}).row;
          if (x.leave && x.leave.k !== 'plan') return (cells[e.id][d] = { lv: 1 });
          if (x.leave) return (cells[e.id][d] = { lv: 1 });
          if (x.at && x.at !== b.id) return (cells[e.id][d] = { lent: 1 });
          if (x.row) return (cells[e.id][d] = { row: x.row });
          if (d < today) return (cells[e.id][d] = {});
          if (x.wod != null && new Date(d + 'T00:00:00Z').getUTCDay() === x.wod) return (cells[e.id][d] = { row: { off: 1, n: 'Weekly off' }, auto: 1 });
          if (isWork(pv)) return (cells[e.id][d] = { row: { s: pv.s, t: pv.t, s2: pv.s2 || '', t2: pv.t2 || '' }, auto: 1, prevOff: 0 });
          if (common) { const [s, t, s2, t2] = common[0].split('-'); return (cells[e.id][d] = { row: { s, t, s2, t2 }, auto: 1, prevOff: pv && pv.off ? 1 : 0 }); }
          cells[e.id][d] = {};
        });
      }
      const work = (d) => staff.filter((e) => isWork((cells[e.id][d] || {}).row)).length;
      // one weekly off each: only for people with no off in the week; on an auto day, busiest first, never below the minimum
      for (const e of staff) {
        const C2 = cells[e.id]; if (days.some((d) => C2[d] && C2[d].row && C2[d].row.off) || days.some((d) => C2[d] && C2[d].lv)) continue;
        const cand = days.filter((d) => C2[d] && C2[d].auto && isWork(C2[d].row)).sort((a, z) => (C2[z].prevOff - C2[a].prevOff) || (work(z) - work(a)));
        const pick = cand.find((d) => work(d) - 1 >= need) || null;
        if (pick) C2[pick] = { row: { off: 1, n: 'Weekly off' }, auto: 1 };
      }
      for (const e of staff) for (const d of days) { const c = cells[e.id][d]; if (c && c.auto) (add[d] = add[d] || []).push({ e: e.id, ...c.row }); }
      out.push({ br: b.id, name: b.name, need, staff: staff.map((e) => ({ id: e.id, name: e.name, code: e.code })), cells, counts: days.map(work), added: Object.values(add).reduce((s, L) => s + L.length, 0), add });
    }
    if (req.method === 'POST') {
      let n = 0; const errs = [];
      for (const o of out) for (const [d, L] of Object.entries(o.add)) { const r = await save(env, me.co, d, o.br, L, me.name + ' (draft)'); if (r.status === 200) n += L.length; else errs.push(`${o.name} ${d}: ${(await r.json().catch(() => ({}))).error || r.status}`); }
      await audit(env, me.co, me.name, 'sched', '', `Drafted the week from ${from.slice(8, 10)}/${from.slice(5, 7)} for ${out.map((o) => o.name).join(', ').slice(0, 300)} (${n} days)`);
      return json({ ok: true, saved: n, errs });
    }
    return json({ from, days, list: out });
  }
  if (req.method === 'GET' && act === 'docs') {
    // 🪪 documents that end within 60 days (or ended), for Team today
    const today = kwDay(), lim = addDays(today, 60), r = await env.DB.prepare('SELECT e.id, e.code, e.name, e.br, p.v FROM stf_emp e JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1').bind(me.co).all();
    const items = []; for (const x of r.results) { let p = {}; try { p = JSON.parse(x.v || '{}') || {}; } catch (e) {} for (const [k, l] of DOCS) if (isDay(p[k]) && p[k] <= lim) items.push({ e: x.id, code: x.code, name: x.name, br: x.br, k, what: l, d: p[k], left: Math.round((Date.parse(p[k]) - Date.parse(today)) / 864e5) }); }
    items.sort((a, b) => (a.d < b.d ? -1 : 1)); return json({ today, items, branches: brs });
  }
  if (act === 'req') {
    // 🙋🔁 employees' requests and shift swaps (all branches); the admin gives the final yes to requests
    if (req.method === 'GET') return json({ ...(await reqBoard(env, me.co, '')), admin: !!me.admin });
    if (!me.admin) return json({ error: 'Only the admin can do this' }, 403);
    const b = await req.json().catch(() => ({}));
    return reqDecide(env, me.co, str(b.id, 12), !!b.ok, me.name, 'adm');
  }
  if (req.method === 'GET' && act === 'trend') {
    // 📈 the last 6 months for each branch: extra hours (over 8h a day), staff who worked there, days worked, pending offs at the month's end
    const today = kwDay(), mEnd = /^\d{4}-\d{2}$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : today.slice(0, 7);
    const months = []; { let x = mEnd + '-01'; for (let i = 0; i < 6; i++) { months.unshift(x.slice(0, 7)); x = addDays(x, -1).slice(0, 7) + '-01'; } }
    const lo = months[0] + '-01', end = (m) => addDays(addDays(m + '-01', 32).slice(0, 7) + '-01', -1), hi = end(mEnd);
    const [rows, emps, first] = await Promise.all([
      env.DB.prepare('SELECT e, d, br, s, t, s2, t2, off FROM stf_sched WHERE co=? AND d>=? AND d<=?').bind(me.co, lo, hi).all(),
      env.DB.prepare('SELECT id, br, wo, hrs FROM stf_emp WHERE co=? AND act=1').bind(me.co).all(),
      env.DB.prepare('SELECT MIN(d) d FROM stf_sched WHERE co=?').bind(me.co).first(),
    ]);
    const f0 = (first && first.d) || '', balFrom = (await kvGet(env, `x:sched:balfrom:${me.co}`)) || f0;
    const out = {}; for (const b of brs) out[b.id] = months.map(() => ({ exM: 0, staff: 0, days: 0, wo: null }));
    const seen = months.map(() => ({}));
    for (const r of rows.results) {
      const i = months.indexOf(r.d.slice(0, 7)), o = out[r.br] && out[r.br][i]; if (!o || r.off || !r.s || !r.t) continue;
      const w = spanM(r.s, r.t) + (r.s2 && r.t2 ? spanM(r.s2, r.t2) : 0); o.days++; if (w > 480) o.exM += w - 480;
      const k = r.br + '|' + r.e; if (!seen[i][k]) { seen[i][k] = 1; o.staff++; }
    }
    // pending offs at each month's end (by the branch each person is in now); months before the balance started have none
    for (let i = 0; i < months.length; i++) {
      const m = months[i], upto = end(m) < today ? end(m) : today; if (!balFrom || upto < balFrom || m > today.slice(0, 7)) continue;
      const RB = await runBal(env, me.co, emps.results, upto);
      for (const e of emps.results) { const o = out[e.br] && out[e.br][i]; if (!o) continue; o.wo = Math.round(((o.wo || 0) + ((RB[e.id] || {}).wo ?? 0)) * 100) / 100; }
    }
    return json({ months, branches: brs, data: out, from: f0, today });
  }
  if (act === 'conv') {
    if (req.method === 'GET') { const e = str(url.searchParams.get('e'), 20); return json({ list: (await convList(env, me.co)).filter((x) => !e || x.e === e).slice(-500), admin: !!me.admin }); }
    if (!me.admin) return json({ error: 'Only the admin can do this' }, 403);
    const b = await req.json().catch(() => ({}));
    if (b.id) return convDecide(env, me.co, str(b.id, 12), !!b.ok, me.name, 'adm');
    return convNew(env, me.co, str(b.e, 20), b.k === 'paid' ? 'paid' : 'off', b.h, b.n, me.name, 'adm');
  }
  if (req.method === 'GET' && act === 'team') {
    // 👥 Team today: requests still waiting in HR, leaves that start or end in the next 7 days, holidays this week
    const today = kwDay(), wk = addDays(today, 7);
    const WAIT = "coalesce(x.st,'') NOT IN ('ok','no','del','cancel','x','done')";
    const q = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then((r) => r.results).catch(() => []);
    const [lv, er, sw, rq, soon, hol] = await Promise.all([
      q(`SELECT x.e, x.k, x.d1, x.d2, x.days, x.at, e.name, e.br FROM hr_leave x LEFT JOIN stf_emp e ON e.co=x.co AND e.id=x.e WHERE x.co=? AND ${WAIT} AND x.d2 >= ? ORDER BY x.d1 LIMIT 30`, me.co, today),
      q(`SELECT x.e, x.k, x.at, e.name, e.br FROM hr_ereq x LEFT JOIN stf_emp e ON e.co=x.co AND e.id=x.e WHERE x.co=? AND ${WAIT} ORDER BY x.at DESC LIMIT 30`, me.co),
      q(`SELECT x.a e, x.d, x.at, e.name, e.br, b.name bname FROM hr_swap x LEFT JOIN stf_emp e ON e.co=x.co AND e.id=x.a LEFT JOIN stf_emp b ON b.co=x.co AND b.id=x.b WHERE x.co=? AND ${WAIT} AND x.d >= ? ORDER BY x.d LIMIT 30`, me.co, today),
      q(`SELECT x.e, x.k, x.at, e.name, e.br FROM hr_req x LEFT JOIN stf_emp e ON e.co=x.co AND e.id=x.e WHERE x.co=? AND ${WAIT} ORDER BY x.at DESC LIMIT 30`, me.co),
      q(`SELECT x.e, x.k, x.d1, x.d2, e.name, e.br FROM hr_leave x JOIN stf_emp e ON e.co=x.co AND e.id=x.e AND e.act=1 WHERE x.co=? AND x.st='ok' AND ((x.d1 > ? AND x.d1 <= ?) OR (x.d2 >= ? AND x.d2 < ?)) ORDER BY x.d1 LIMIT 40`, me.co, today, wk, addDays(today, -1), wk),
      holidays(env, me.co),
    ]);
    const pending = [
      ...lv.map((r) => ({ t: 'leave', e: r.e, name: r.name || '', br: r.br || '', k: r.k || '', d1: r.d1, d2: r.d2, days: r.days || 0, at: r.at || 0 })),
      ...er.map((r) => ({ t: 'ereq', e: r.e, name: r.name || '', br: r.br || '', k: r.k || '', at: r.at || 0 })),
      ...sw.map((r) => ({ t: 'swap', e: r.e, name: r.name || '', br: r.br || '', with: r.bname || '', d1: r.d, at: r.at || 0 })),
      ...rq.map((r) => ({ t: 'req', e: r.e, name: r.name || '', br: r.br || '', k: r.k || '', at: r.at || 0 })),
    ];
    const events = [];
    for (const r of soon) {
      if (r.d1 > today && r.d1 <= wk) events.push({ t: 'start', d: r.d1, e: r.e, name: r.name || '', br: r.br || '', k: r.k || '', d2: r.d2 });
      const back = addDays(r.d2, 1); if (back >= today && back <= wk) events.push({ t: 'back', d: back, e: r.e, name: r.name || '', br: r.br || '', k: r.k || '' });
    }
    for (const [d, n] of Object.entries(hol || {})) if (d >= today && d <= wk) events.push({ t: 'hol', d, name: String(n || '') });
    events.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    // ⚠ needs attention: approved plan leave in the next 14 days, pending offs > 4, extra hours > 40, 8+ days in a row without an off
    const attn = { leave: [], pending: [], extra: [], run: [] };
    try {
      const emps = (await env.DB.prepare('SELECT id, name, code, br, wo, hrs FROM stf_emp WHERE co=? AND act=1').bind(me.co).all()).results;
      const [PLAN, RB, wk2] = await Promise.all([lpApproved(env, me.co), runBal(env, me.co, emps, today),
        env.DB.prepare('SELECT e, d, s, t, off FROM stf_sched WHERE co=? AND d >= ? AND d <= ?').bind(me.co, addDays(today, -30), today).all().then((r) => r.results)]);
      const by = Object.fromEntries(emps.map((e) => [e.id, e])), d14 = addDays(today, 14), nBr = {};
      emps.forEach((e) => (nBr[e.br] = (nBr[e.br] || 0) + 1));
      for (const [e, ps] of Object.entries(PLAN)) { const x = by[e]; if (!x) continue;
        for (const [a, b] of ps) if (a > today && a <= d14) {
          const away = emps.filter((y) => y.br === x.br && planOn(PLAN, y.id, a)).length;
          attn.leave.push({ e, name: x.name, br: x.br, d1: a, d2: b, left: (nBr[x.br] || 0) - away }); } }
      attn.leave.sort((a, b) => (a.d1 < b.d1 ? -1 : 1));
      for (const x of emps) { const o = RB[x.id] || {}, wo = o.wo ?? (+x.wo || 0), hrs = o.hrs ?? (+x.hrs || 0);
        if (wo > 4) attn.pending.push({ e: x.id, name: x.name, br: x.br, v: Math.round(wo * 100) / 100 });
        if (hrs > 40) attn.extra.push({ e: x.id, name: x.name, br: x.br, v: Math.round(hrs * 100) / 100 }); }
      attn.pending.sort((a, b) => b.v - a.v); attn.extra.sort((a, b) => b.v - a.v);
      const rows = {}; for (const r of wk2) (rows[r.e] = rows[r.e] || {})[r.d] = r;
      for (const [e, m] of Object.entries(rows)) { const x = by[e]; if (!x) continue;
        let n = 0, d = today; if (!(m[d] && !m[d].off && m[d].s)) d = addDays(today, -1);
        while (m[d] && !m[d].off && m[d].s && n < 31) { n++; d = addDays(d, -1); }
        if (n >= 8) attn.run.push({ e, name: x.name, br: x.br, v: n, since: addDays(d, 1) }); }
      attn.run.sort((a, b) => b.v - a.v);
    } catch (x) {}
    return json({ today, pending, events, attn });
  }
  if (act === 'close') {
    const C = await closedMonths(env, me.co);
    if (req.method === 'GET') return json({ months: C, admin: !!me.admin });
    if (!me.admin) return json({ error: 'Only the admin can close or reopen a month' }, 403);
    const b = await req.json().catch(() => ({})), m = /^\d{4}-\d{2}$/.test(b.m || '') ? b.m : '';
    if (!m) return json({ error: 'Bad month' }, 400);
    if (b.close) {
      if (m >= kwDay().slice(0, 7)) return json({ error: 'A month can be closed after it ends' }, 400);
      const u = new URL(url.origin + '/api/x/sched-admin/report?m=' + m), r = await adminApi(env, new Request(u), u, me, 'report');
      if (r.status !== 200) return r;
      const snap = await r.text();
      C[m] = { by: me.name, at: Date.now() };
      await env.DB.batch([kvSet(env, `x:sched:closesnap:${me.co}:${m}`, snap), kvSet(env, `x:sched:close:${me.co}`, JSON.stringify(C))]);
    } else { delete C[m]; await env.DB.batch([kvSet(env, `x:sched:close:${me.co}`, JSON.stringify(C)), env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:sched:closesnap:${me.co}:${m}`)]); }
    return json({ ok: true, months: C });
  }
  if (req.method === 'GET' && act === 'report') {
    // 📑 monthly staff report (?m=YYYY-MM): hours worked, extra over 8h a day, permissions, offs owed, leave and the annual balance
    const today = kwDay(), m = /^\d{4}-\d{2}$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : today.slice(0, 7);
    // 🔒 a closed month: the numbers as they were when it was closed (the day-by-day window and Excel day by day stay live)
    if (!url.searchParams.get('e') && url.searchParams.get('grid') !== '1' && url.searchParams.get('live') !== '1') {
      const cm = (await closedMonths(env, me.co))[m];
      if (cm) { const s = await kvGet(env, `x:sched:closesnap:${me.co}:${m}`); if (s) { try { const j = JSON.parse(s); j.closed = cm; j.canEdit = !!me.edit; return json(j); } catch (x) {} } }
    }
    const m0 = m + '-01', m1 = addDays(addDays(m0, 32).slice(0, 7) + '-01', -1), y = m.slice(0, 4), last = m1 < today ? m1 : today;
    const DAY = 8 * 60;
    let cfg = {}; try { cfg = JSON.parse((await kvGet(env, `v2:co:${me.co}:hrcfg`)) || '{}') || {}; } catch (e) {}
    const annualDef = Number.isFinite(+cfg.annualDays) && cfg.annualDays !== '' && cfg.annualDays != null ? +cfg.annualDays : 30;
    const [emps, rows, lv, used, bal, ot, first, otOk] = await Promise.all([
      env.DB.prepare('SELECT e.id, e.code, e.name, e.br, e.job, e.phone, e.wo, e.po, e.hrs, p.v prof FROM stf_emp e LEFT JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1 ORDER BY e.ord, e.name').bind(me.co).all(),
      env.DB.prepare('SELECT e, d, s, t, s2, t2, off, n, br FROM stf_sched WHERE co=? AND d>=? AND d<=?').bind(me.co, m0, m1).all(),
      env.DB.prepare("SELECT e, k, d1, d2 FROM hr_leave WHERE co=? AND st='ok' AND d1<=? AND d2>=?").bind(me.co, m1, m0).all(),
      env.DB.prepare("SELECT e, COALESCE(SUM(days),0) n FROM hr_leave WHERE co=? AND k='annual' AND st='ok' AND substr(d1,1,4)=? GROUP BY e").bind(me.co, y).all(),
      env.DB.prepare('SELECT e, v FROM hr_bal WHERE co=?').bind(me.co).all(),
      env.DB.prepare("SELECT e, COALESCE(SUM(h),0) h FROM hr_ot WHERE co=? AND d>=? AND d<=? AND COALESCE(k,'')<>'sched' GROUP BY e").bind(me.co, m0, m1).all(),
      env.DB.prepare('SELECT MIN(d) d FROM stf_sched WHERE co=?').bind(me.co).first(),
      // ✓ extra hours approved from this report (saved in the HR overtime table as kind 'sched')
      env.DB.prepare("SELECT e, COALESCE(SUM(h),0) h, MAX(\"by\") who FROM hr_ot WHERE co=? AND d>=? AND d<=? AND k='sched' GROUP BY e").bind(me.co, m0, m1).all(),
    ]);
    const balLk = await balLocks(env, me.co), RB = await runBal(env, me.co, emps.results, today), PLAN = await lpApproved(env, me.co), RQY = (await reqList(env, me.co)).filter((r) => r.k === 'annual' && r.st === 'ok' && r.d1.slice(0, 4) === y), CVM = (await convList(env, me.co)).filter((c) => c.st === 'ok' && c.d >= m0 && c.d <= m1);
    // 🔁 transfers this month (Kuwait time), each with what was kept when it happened
    const t0 = Date.parse(m0 + 'T00:00:00+03:00'), t1 = Date.parse(addDays(m1, 1) + 'T00:00:00+03:00');
    const [mvs, mvk] = await Promise.all([
      env.DB.prepare("SELECT id, e, at, a, b, \"by\" FROM stf_hist WHERE co=? AND k='transfer' AND at>=? AND at<? ORDER BY at").bind(me.co, t0, t1).all().then((r) => r.results).catch(() => []),
      env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:mv:${me.co}:`, `x:mv:${me.co}:\uffff`).all().then((r) => r.results).catch(() => []),
    ]);
    // 🕘 check-ins from the employee links this month (x:att), and when each person first used it (x:attu)
    const [atk, atu] = await Promise.all([
      env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:att:${me.co}:${m0}:`, `x:att:${me.co}:${m1}:\uffff`).all().then((r) => r.results).catch(() => []),
      env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(`x:attu:${me.co}:`, `x:attu:${me.co}:\uffff`).all().then((r) => r.results).catch(() => []),
    ]);
    const ATT = {}; for (const r of atk) { const s = r.k.split(':'); try { (ATT[s[4]] = ATT[s[4]] || {})[s[3]] = JSON.parse(r.v); } catch (x) {} }
    const ATU = Object.fromEntries(atu.map((r) => [r.k.split(':').pop(), +r.v || 0])), GRACE = Number.isFinite(+cfg.lateGraceMin) && cfg.lateGraceMin !== '' && cfg.lateGraceMin != null ? +cfg.lateGraceMin : 10;
    const kwHM = (ms) => { const s = new Date(ms + 3 * 3600e3).toISOString().slice(11, 16); return +s.slice(0, 2) * 60 + +s.slice(3); }, hm2 = (v) => +v.slice(0, 2) * 60 + +v.slice(3);
    const attOf = (eid, d, r) => { const a = (ATT[eid] || {})[d]; if (!a || !a.in) return null; let late = kwHM(a.in) - hm2(r.s); if (late < -720) late += 1440; if (late > 720) late -= 1440;
      return { in: a.in, out: a.out || 0, late: late > GRACE ? late : 0, far: !!(a.inLoc && a.inLoc.m != null && a.inLoc.m > 300 + (a.inLoc.acc || 0)), noLoc: !!(a.inLoc && a.inLoc.no) }; };
    const mvInfo = {}; for (const r of mvk) { try { mvInfo[r.k.split(':').pop()] = JSON.parse(r.v); } catch (x) {} }
    const mvBy = {}; for (const h of mvs) { const i = mvInfo[h.id] || {}; (mvBy[h.e] = mvBy[h.e] || []).push({ at: h.at, d: new Date(h.at + 3 * 3600e3).toISOString().slice(0, 10), a: h.a, b: h.b, by: h.by || '', n: i.n || '', wo: i.wo, hrs: i.hrs }); }
    const okBy = {}; otOk.results.forEach((r) => (okBy[r.e] = { h: +r.h || 0, by: r.who || '' }));
    // counting starts on the first day the schedule was used (days before it are not "not set")
    const start = first && first.d && first.d > m0 ? first.d : m0, HOL = await holidays(env, me.co);
    const mins = (a, b) => { if (!a || !b) return 0; const [h1, n1] = a.split(':').map(Number), [h2, n2] = b.split(':').map(Number); let x = h2 * 60 + n2 - (h1 * 60 + n1); if (x <= 0) x += 1440; return x; };
    const permM = (n) => { const mm = /permission\s*(\d+(?:\.\d+)?)\s*h/i.exec(n || ''); return mm ? Math.round(+mm[1] * 60) : 0; };
    const usedBy = {}; used.results.forEach((r) => (usedBy[r.e] = +r.n || 0)); RQY.forEach((r) => (usedBy[r.e] = (usedBy[r.e] || 0) + r.days));
    const balBy = {}; bal.results.forEach((r) => { try { balBy[r.e] = JSON.parse(r.v || '{}') || {}; } catch (e) {} });
    const otBy = {}; ot.results.forEach((r) => (otBy[r.e] = +r.h || 0));
    const rowBy = {}; rows.results.forEach((r) => ((rowBy[r.e] = rowBy[r.e] || {})[r.d] = r));
    const lvBy = {}; lv.results.forEach((l) => (lvBy[l.e] = lvBy[l.e] || []).push(l));
    const days = []; for (let d = m0; d <= m1; d = addDays(d, 1)) days.push(d);
    const one = url.searchParams.get('e') || '', detail = [], grid = url.searchParams.get('grid') === '1';
    const people = emps.results.map((e) => {
      let p = {}; try { p = JSON.parse(e.prof || '{}') || {}; } catch (x) {}
      const R = { id: e.id, code: e.code || '', name: e.name || '', br: e.br || '', job: e.job || '', woSys: +e.wo || 0, poSys: +e.po || 0, hrsSys: +e.hrs || 0, balBy: balLk[e.id] ? { by: balLk[e.id].by, at: balLk[e.id].at } : null,
        workDays: 0, workM: 0, extraM: 0, extraDays: 0, splitDays: 0, off: 0, weeklyOff: 0, permM: 0, permN: 0, half: 0, sick: 0, holiday: 0, late: 0, training: 0,
        leaveDays: 0, leaveBy: {}, notSet: 0, attN: 0, lateN: 0, lateM: 0, noIn: 0, farN: 0, otHr: otBy[e.id] || 0, otOk: okBy[e.id] ? okBy[e.id].h : null, otBy: okBy[e.id] ? okBy[e.id].by : '', lvUpto: 0, phone: e.phone || '', maxRun: 0, holWorked: 0, lieuTaken: 0 };
      let run = 0; const cells = grid ? [] : null;
      // 📍 each branch this month (days worked, hours, extra, offs) from the branch saved on each schedule day
      const BB = {}, tb = (r, d) => { const k = r.br || e.br, o = (BB[k] = BB[k] || { br: k, d0: d, d1: d, days: 0, m: 0, ex: 0, off: 0 }); o.d1 = d; return o; };
      for (const d of days) {
        const r = (rowBy[e.id] || {})[d];
        const l = (lvBy[e.id] || []).find((x) => x.d1 <= d && x.d2 >= d) || (isDay(p.away) && p.away <= d ? { k: 'annual' } : null) || (planOn(PLAN, e.id, d) && !(r && (r.off || r.s)) ? { k: 'annual' } : null);
        const at = !l && r && !r.off && r.s && r.t ? attOf(e.id, d, r) : null;
        if (at) { R.attN++; if (at.late) { R.lateN++; R.lateM += at.late; } if (at.far) R.farN++; }
        else if (!l && r && !r.off && r.s && r.t && d < today && ATU[e.id] && ATU[e.id] < Date.parse(d + 'T00:00:00+03:00')) R.noIn++;
        if (e.id === one) detail.push(l ? { d, lv: l.k } : r ? { d, s: r.s || '', t: r.t || '', s2: r.s2 || '', t2: r.t2 || '', off: r.off ? 1 : 0, n: r.n || '', at, noIn: !at && !r.off && !!r.s && d < today && !!ATU[e.id] && ATU[e.id] < Date.parse(d + 'T00:00:00+03:00') } : { d });
        // 😓 longest run of working days in a row this month
        if (!l && r && !r.off && r.s && r.t) { run++; if (run > R.maxRun) R.maxRun = run; } else run = 0;
        if (cells) cells.push(l ? 'Leave' + (l.k ? ' (' + l.k + ')' : '') : !r ? '' : r.off ? 'Off' + (r.n ? ' · ' + r.n : '') : r.s && r.t ? `${r.s}-${r.t}` + (r.s2 && r.t2 ? ` + ${r.s2}-${r.t2}` : '') + (r.n ? ' · ' + r.n : '') : '');
        if (l) { R.leaveDays++; R.leaveBy[l.k] = (R.leaveBy[l.k] || 0) + 1; if (d <= last && d >= start) R.lvUpto++; continue; }
        if (r) {
          const n = r.n || '';
          if (/sick/i.test(n)) R.sick++; if (/public holiday/i.test(n)) R.holiday++; if (/half day/i.test(n)) R.half++; if (/\blate\b/i.test(n)) R.late++; if (/training/i.test(n)) R.training++;
          const pm = permM(n); if (pm) { R.permM += pm; R.permN++; }
          if (r.off && /in\s*lieu/i.test(n)) R.lieuTaken++;
          if (r.off) { tb(r, d).off++; R.off++; if (!/sick|public holiday|in\s*lieu/i.test(n)) R.weeklyOff++; continue; }
          const w = mins(r.s, r.t) + (r.s2 && r.t2 ? mins(r.s2, r.t2) : 0);
          if (w && HOL[d]) R.holWorked++;
          if (w) { const o = tb(r, d); o.days++; o.m += w; if (w > DAY) o.ex += w - DAY; R.workDays++; R.workM += w; if (r.s2 && r.t2) R.splitDays++; if (w > DAY) { R.extraM += w - DAY; R.extraDays++; } }
          else if (d <= last && d >= start) R.notSet++;
        } else if (d <= last && d >= start) R.notSet++;
      }
      // offs: one a week is due, counting the days up to today (or the whole month if it is over), leave days left out;
      // a day off marked sick leave or public holiday is not the weekly off
      const upto = days.filter((d) => d <= last && d >= start).length - R.lvUpto;
      if (cells) R.cells = cells;
      { const cm = CVM.filter((c) => c.e === e.id); if (cm.length) R.convs = cm.map((c) => ({ k: c.k, h: c.h, days: c.days, d: c.d })); }
      { const bl = Object.values(BB).sort((a, b) => (a.d0 < b.d0 ? -1 : 1)); if (bl.length > 1 || (bl.length === 1 && bl[0].br !== e.br)) R.byBr = bl; if (mvBy[e.id]) R.moves = mvBy[e.id]; }
      R.lieuOwed = Math.max(0, R.holWorked - R.lieuTaken);
      R.offDue = Math.floor(Math.max(0, upto) / 7); R.offMissed = Math.max(0, R.offDue - R.weeklyOff);
      // 🧮 the running balance (what the manager entered + counted from the next day): pending offs and extra hours now
      { const o = RB[e.id]; R.offPending = o ? o.wo : R.woSys; R.hrsNow = o ? o.hrs : R.hrsSys; R.balFrom = o ? o.from : ''; R.exNewM = o ? o.exM : 0; R.offDueNew = o ? o.due : 0; R.offTakenNew = o ? o.taken : 0; R.moLeft = o && o.mo != null ? o.mo : null; R.moTaken = o && o.mo != null ? o.moT : null; R.moN = o && o.mo != null ? o.moN : null; }
      const b = balBy[e.id] || {}, ent = (b.annual ?? annualDef) + (+b.carry || 0);
      R.annual = { ent, used: usedBy[e.id] || 0, left: +(ent - (usedBy[e.id] || 0)).toFixed(1), base: b.annual ?? annualDef, carry: +b.carry || 0, own: b.annual != null };
      return R;
    });
    if (one) return json({ holidays: HOL, m, m0, m1, last, start, today, person: people.find((x) => x.id === one) || null, detail, phone: (await env.DB.prepare('SELECT phone FROM stf_emp WHERE co=? AND id=?').bind(me.co, one).first())?.phone || '' });
    return json({ holidays: Object.fromEntries(Object.entries(HOL).filter(([d]) => d >= m0 && d <= m1)), m, m0, m1, last, start, today, branches: brs, people, dayHours: 8, annualDays: annualDef, canEdit: !!me.edit, attOn: people.some((p) => p.attN || p.noIn), grace: GRACE });
  }
  if (req.method === 'GET' && act === 'log') {
    // 🕘 changes for one employee (?e=) — the last 60 days, newest first
    await ensure(env);
    // or a branch on a day (?br=&d=): everyone who was in that branch that day, with the name and where the change came from
    if (url.searchParams.get('br')) {
      const br = str(url.searchParams.get('br'), 20), d = isDay(url.searchParams.get('d') || '') ? url.searchParams.get('d') : kwDay();
      const [lg, rows, emps] = await Promise.all([
        env.DB.prepare('SELECT d, e, old, new, "by", at FROM stf_sched_log WHERE co=? AND d=? ORDER BY at DESC LIMIT 300').bind(me.co, d).all(),
        env.DB.prepare('SELECT e, br FROM stf_sched WHERE co=? AND d=?').bind(me.co, d).all(),
        env.DB.prepare('SELECT id, code, name, br FROM stf_emp WHERE co=?').bind(me.co).all(),
      ]);
      const at = Object.fromEntries(rows.results.map((r) => [r.e, r.br])), em = Object.fromEntries(emps.results.map((e) => [e.id, e])), dayStart = Date.parse(d + 'T00:00:00+03:00');
      const items = lg.results.filter((x) => (at[x.e] || (em[x.e] || {}).br) === br).map((x) => ({ ...x, name: (em[x.e] || {}).name || x.e, code: (em[x.e] || {}).code || '',
        src: /\(swap\)/i.test(x.by || '') ? 'swap' : /\(link\)/i.test(x.by || '') ? 'link' : /\((request|leave)\)/i.test(x.by || '') ? 'req' : 'sys', late: x.at >= dayStart }));
      return json({ d, br, items });
    }
    const e = str(url.searchParams.get('e'), 20), r = await env.DB.prepare('SELECT d, old, new, "by", at FROM stf_sched_log WHERE co=? AND e=? AND d >= ? ORDER BY at DESC LIMIT 200').bind(me.co, e, addDays(kwDay(), -60)).all();
    return json({ items: r.results });
  }
  if (req.method === 'GET' && act === 'week') {
    // 📊 7 days from ?from= for the Excel sheet: each employee's hours per day
    const from = isDay(url.searchParams.get('from')) ? url.searchParams.get('from') : kwDay();
    const days = [...Array(7)].map((_, i) => addDays(from, i)), out = [];
    out.push(...(await Promise.all(days.map((d) => day(env, me.co, d, '')))));
    return json({ days, branches: brs, sheets: out.map((s) => s.staff.map((e) => ({ id: e.id, code: e.code, name: e.name, br: e.br, job: e.job, leave: !!e.leave, row: e.row }))) });
  }
  if (req.method === 'GET') {
    const d = isDay(url.searchParams.get('d')) ? url.searchParams.get('d') : kwDay();
    // ⚡ everything at once: a few queries in parallel instead of ~45 one after another
    const kvLike = (pre) => env.DB.prepare('SELECT k, v FROM kv WHERE k >= ? AND k < ?').bind(pre, pre + '\uffff').all().then((r) => Object.fromEntries(r.results.map((x) => [x.k.slice(pre.length), x.v])));
    const [sheet, link, pinKv, plKv, biR, brcfg, wk] = await Promise.all([
      day(env, me.co, d, ''),
      me.edit ? linkOf(env, me.co, false) : '',
      me.edit ? kvLike(`x:sched:pin:${me.co}:`) : {},
      me.edit ? kvLike(`x:sched:pl:${me.co}:`) : {},
      me.edit ? env.DB.prepare(`SELECT id, br, name, phone FROM stf_emp WHERE co=? AND act=1 AND job IN ('Branch In charge', 'BI') ORDER BY ord, name`).bind(me.co).all() : { results: [] },
      brCfgAll(env, me.co),
      env.DB.prepare('SELECT d, e, s, t, s2, t2, off FROM stf_sched WHERE co=? AND d >= ? AND d <= ?').bind(me.co, addDays(d, -6), d).all(),
    ]);
    // 😓 fatigue: days in a row working up to this day, and hours in the last 7 days
    const byE = {}; for (const r of wk.results) (byE[r.e] = byE[r.e] || {})[r.d] = r;
    const fat = {};
    for (const [e, m] of Object.entries(byE)) {
      let streak = 0; for (let i = 0; i < 7; i++) { const r = m[addDays(d, -i)]; if (r && !r.off && r.s && r.t) streak++; else break; }
      let mins = 0; for (const r of Object.values(m)) if (!r.off && r.s && r.t) mins += spanM(r.s, r.t) + (r.s2 && r.t2 ? spanM(r.s2, r.t2) : 0);
      if (streak >= 7 || mins > 60 * 60) fat[e] = { streak, mins };
    }
    const pins = {}, bi = {};
    if (me.edit) {
      await Promise.all(brs.filter((b) => !pinKv[b.id]).map(async (b) => { pinKv[b.id] = await pinOf(env, me.co, b.id, false); }));
      for (const b of brs) pins[b.id] = pinKv[b.id];
      // each branch's Branch In charge, with the phone saved in the Staff list (to send their link on WhatsApp)
      await Promise.all(biR.results.filter((x) => !plKv[x.id]).map(async (x) => { plKv[x.id] = await plinkOf(env, me.co, x.id, false); }));
      const toks = biR.results.map((x) => plKv[x.id]).filter(Boolean), extra = {};
      for (let i = 0; i < toks.length; i += 40) {
        const part = toks.slice(i, i + 40), keys = part.flatMap((k) => [`x:sched:pt:${k}`, `x:sched:cardsig:${k}`]);
        const r = await env.DB.prepare(`SELECT k, v FROM kv WHERE k IN (${keys.map(() => '?').join(',')})`).bind(...keys).all();
        for (const x of r.results) extra[x.k] = x.v;
      }
      for (const x of biR.results) {
        const pl = plKv[x.id]; let rec = null; try { rec = JSON.parse(extra[`x:sched:pt:${pl}`] || 'null'); } catch (e) {}
        (bi[x.br] = bi[x.br] || []).push({ id: x.id, name: x.name || '', phone: x.phone || '', plink: pl, bound: !!(rec && rec.dev), card: extra[`x:sched:cardsig:${pl}`] || '' });
      }
    }
    let subs = [], emps = [];
    if (me.edit) {
      const OFF = await offMap(env, me.co); for (const k in bi) for (const x of bi[k]) if (OFF[x.id]) x.off = 1;
      subs = subNext(await subList(env, me.co));
      await withSubs(env, me.co, bi);
      for (const s of subs) { if (s.d1 > kwDay()) continue; const l = bi[s.br] || []; const c = l.find((x) => x.id === s.sub && x.cover); if (c) { const pl = c.plink; let rec = null; try { rec = JSON.parse((await kvGet(env, `x:sched:pt:${pl}`)) || 'null'); } catch (e) {} c.bound = !!(rec && rec.dev); } }
      emps = (await env.DB.prepare('SELECT id, name, br, job FROM stf_emp WHERE co=? AND act=1 ORDER BY name').bind(me.co).all()).results;
    }
    return json({ ...sheet, branches: brs, link, pins, bi, subs, emps, canEdit: me.edit, brcfg, fat, holidays: await holidays(env, me.co) });
  }
  if (!me.edit) return json({ error: 'No permission to edit' }, 403);
  const body = await req.json().catch(() => ({}));
  if (act === 'link') return json({ ok: true, link: await linkOf(env, me.co, true) });
  if (act === 'otok') {
    // ✓ approve extra hours for a month: { m: 'YYYY-MM', items: [{ e, h }] } — h 0 takes the approval away
    const m = /^\d{4}-\d{2}$/.test(body.m || '') ? body.m : '';
    if (!m) return json({ error: 'Bad month' }, 400);
    const m1 = addDays(addDays(m + '-01', 32).slice(0, 7) + '-01', -1), items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
    const ids = [...new Set(items.map((x) => str(x && x.e, 20)).filter(Boolean))];
    if (!ids.length) return json({ ok: true, n: 0 });
    const have = new Set();
    for (let i = 0; i < ids.length; i += 80) { const part = ids.slice(i, i + 80); (await env.DB.prepare(`SELECT id FROM stf_emp WHERE co=? AND id IN (${part.map(() => '?').join(',')})`).bind(me.co, ...part).all()).results.forEach((r) => have.add(r.id)); }
    const now = Date.now(), st = [];
    for (const x of items) {
      const e = str(x && x.e, 20); if (!have.has(e)) continue;
      const h = Math.round(Math.min(300, Math.max(0, +x.h || 0)) * 100) / 100, id = 'sx' + m.replace('-', '') + e;
      st.push(h > 0
        ? env.DB.prepare('INSERT INTO hr_ot (co,id,e,d,h,k,n,"by",at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(co,id) DO UPDATE SET h=excluded.h, "by"=excluded."by", at=excluded.at').bind(me.co, id, e, m1, h, 'sched', 'Approved from the schedule report', me.name, now)
        : env.DB.prepare('DELETE FROM hr_ot WHERE co=? AND id=?').bind(me.co, id));
    }
    if (st.length) await env.DB.batch(st);
    return json({ ok: true, n: st.length });
  }
  if (act === 'adj') return adjApi(env, body, me.co, '', me.name, 'adm');
  if (act === 'balopen') {
    // 🧾 let the branch manager enter one employee's previous balance again
    const e = str(body.e, 20), locks = await balLocks(env, me.co);
    if (!locks[e]) return json({ ok: true });
    delete locks[e]; await kvSet(env, `x:sched:bal:${me.co}`, JSON.stringify(locks)).run();
    return json({ ok: true });
  }
  if (act === 'bal') {
    // 🌴 annual leave balance for one employee: { e, annual, carry } — same shape the HR screens use
    const e = str(body.e, 20), emp = await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=?').bind(me.co, e).first();
    if (!emp) return json({ error: 'Employee not found' }, 404);
    const a = +body.annual, c = +(body.carry || 0);
    if (!Number.isFinite(a) || a < 0 || a > 365 || !Number.isFinite(c) || c < -365 || c > 365) return json({ error: 'Check the numbers' }, 400);
    const old = await env.DB.prepare('SELECT v FROM hr_bal WHERE co=? AND e=?').bind(me.co, e).first();
    let v = {}; try { v = JSON.parse((old && old.v) || '{}') || {}; } catch (x) {}
    v.annual = Math.round(a * 10) / 10; v.carry = Math.round(c * 10) / 10;
    await env.DB.prepare('INSERT INTO hr_bal (co,e,v,"by",at) VALUES (?,?,?,?,?) ON CONFLICT(co,e) DO UPDATE SET v=excluded.v,"by"=excluded."by",at=excluded.at').bind(me.co, e, JSON.stringify(v), me.name, Date.now()).run();
    await audit(env, me.co, me.name, 'balance', e, `Annual leave balance → ${v.annual} days${v.carry ? ' + carried ' + v.carry : ''}`);
    return json({ ok: true, v });
  }
  if (act === 'holidays') {
    // 🎉 { map: { 'YYYY-MM-DD': name | '' } }
    const all = await holidays(env, me.co), m = body && typeof body.map === 'object' && body.map ? body.map : {};
    for (const [d, n] of Object.entries(m).slice(0, 100)) { if (!isDay(d)) continue; const v = str(n, 40); if (v) all[d] = v; else delete all[d]; }
    const keep = Object.fromEntries(Object.entries(all).filter(([d]) => d >= addDays(kwDay(), -400)).sort());
    await kvSet(env, `x:sched:hol:${me.co}`, JSON.stringify(keep)).run();
    return json({ ok: true, holidays: keep });
  }
  if (act === 'lend') {
    // 🔁 work at another branch for one day: { d, e, to, s, t } (to = their own branch → back home)
    const d = str(body.d, 10), e = str(body.e, 20), to = str(body.to, 20);
    if (!isDay(d)) return json({ error: 'Check the date' }, 400);
    if ((await closedMonths(env, me.co))[d.slice(0, 7)]) return json({ error: 'This month is closed. Ask the admin to reopen it.', closed: 1 }, 423);
    const x = await env.DB.prepare('SELECT id, br, name FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, e).first();
    if (!x) return json({ error: 'Employee not found' }, 404);
    if (!brs.some((b) => b.id === to)) return json({ error: 'Branch not found' }, 404);
    await ensure(env);
    const cur = await env.DB.prepare('SELECT s, t, s2, t2, off, n FROM stf_sched WHERE co=? AND d=? AND e=?').bind(me.co, d, e).first();
    const s = isTime(body.s) ? body.s : (cur && cur.s) || '', tt = isTime(body.t) ? body.t : (cur && cur.t) || '';
    const now = Date.now(), toName = (brs.find((b) => b.id === to) || {}).name || '';
    if (to === x.br && !cur) return json({ ok: true });
    await env.DB.batch([env.DB.prepare(`INSERT INTO stf_sched (co, d, e, br, s, t, s2, t2, off, n, "by", at) VALUES (?, ?, ?, ?, ?, ?, '', '', 0, ?, ?, ?)
      ON CONFLICT (co, d, e) DO UPDATE SET br=excluded.br, s=excluded.s, t=excluded.t, s2='', t2='', off=0, n=excluded.n, "by"=excluded."by", at=excluded.at`).bind(me.co, d, e, to, s, tt, to === x.br ? '' : `At ${toName}`, me.name, now),
      logIt(env, me.co, d, e, cur ? rowTxt(cur) : '', `${s && tt ? s + '-' + tt : ''} · ${to === x.br ? 'back home' : 'at ' + toName}`, me.name, now)]);
    return json({ ok: true });
  }
  if (act === 'elinks') {
    // 👤 employees' own read-only links ({ ids: [...] } or all active staff)
    const ids = (Array.isArray(body.ids) && body.ids.length ? body.ids : (await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND act=1').bind(me.co).all()).results.map((x) => x.id)).slice(0, 500).map((x) => str(x, 20));
    const ok = new Set((await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND act=1').bind(me.co).all()).results.map((x) => x.id));
    return json({ ok: true, links: await elinkMap(env, me.co, ids.filter((x) => ok.has(x))) });
  }
  if (act === 'brcfg') {
    const all = await brCfgAll(env, me.co), m = body && typeof body.map === 'object' && body.map ? body.map : {};
    for (const [br, x] of Object.entries(m)) { if (!brs.some((b) => b.id === br)) continue; const c = cleanCfg(x); if (Object.keys(c).length) all[br] = c; else delete all[br]; }
    await kvSet(env, `x:sched:brcfg:${me.co}`, JSON.stringify(all)).run();
    await audit(env, me.co, me.name, 'settings', '', `Changed branch settings (${Object.keys(m).filter((b) => brs.some((x) => x.id === b)).map((b) => (brs.find((x) => x.id === b) || {}).name).join(', ').slice(0, 300)})`);
    return json({ ok: true, brcfg: all });
  }
  if (act === 'wod') {
    // 🗓 fixed weekly off day per employee, kept in the staff profile: { map: { <emp id>: 0-6 | null } }
    const map = body && typeof body.map === 'object' && body.map ? body.map : {};
    const ids = Object.keys(map).slice(0, 500), now = Date.now();
    if (!ids.length) return json({ ok: true, saved: 0 });
    const ok = new Set((await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND act=1').bind(me.co).all()).results.map((x) => x.id)), st = [];
    for (const id of ids) {
      if (!ok.has(id)) continue; const v = map[id];
      if (Number.isInteger(v) && v >= 0 && v <= 6) st.push(env.DB.prepare(`INSERT INTO stf_prof (co, e, v, "by", at) VALUES (?, ?, json_object('wod', ?), ?, ?)
        ON CONFLICT (co, e) DO UPDATE SET v = json_set(CASE WHEN json_valid(stf_prof.v) THEN stf_prof.v ELSE '{}' END, '$.wod', ?), "by" = excluded."by", at = excluded.at`).bind(me.co, id, v, me.name, now, v));
      else st.push(env.DB.prepare(`UPDATE stf_prof SET v = json_remove(v, '$.wod'), "by" = ?, at = ? WHERE co=? AND e=? AND json_valid(v)`).bind(me.name, now, me.co, id));
    }
    for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
    return json({ ok: true, saved: st.length });
  }
  if (act === 'card') {
    const tok = str(body.tok, 20), sig = str(body.sig, 200), png = String(body.png || '');
    const rec = await plinkRec(env, tok);
    if (!rec || rec.co !== me.co) return json({ error: 'Link not found' }, 404);
    if (!(png.startsWith('iVBORw0KGgo') || png.startsWith('/9j/')) || png.length > 600000 || !/^[A-Za-z0-9+/=]+$/.test(png)) return json({ error: 'Bad picture' }, 400);
    await env.DB.batch([kvSet(env, `x:sched:card:${tok}`, png), kvSet(env, `x:sched:cardsig:${tok}`, sig)]);
    return json({ ok: true });
  }
  if (act === 'sub') {   // ✈ { br, mgr, sub, d1, d2 }
    const br = str(body.br, 20), mgr = str(body.mgr, 20), sb = str(body.sub, 20), d1 = str(body.d1, 10), d2 = str(body.d2, 10);
    if (!brs.some((b) => b.id === br)) return json({ error: 'Branch not found' }, 404);
    if (!isDay(d1) || !isDay(d2) || d2 < d1) return json({ error: 'Check the dates' }, 400);
    if (d2 < kwDay()) return json({ error: 'The last day is already over' }, 400);
    if (Date.parse(d2) - Date.parse(d1) > 180 * 864e5) return json({ error: 'Up to 6 months' }, 400);
    if (mgr === sb) return json({ error: 'Pick someone else to cover' }, 400);
    const m = await env.DB.prepare('SELECT id, name FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, mgr).first(), s = await env.DB.prepare('SELECT id, name FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, sb).first();
    if (!m || !s) return json({ error: 'Employee not found' }, 404);
    const L = await subList(env, me.co), open = subNext(L);
    if (open.some((x) => x.mgr === mgr && x.d1 <= d2 && x.d2 >= d1)) return json({ error: `${m.name} is already away in these days. End that first.` }, 400);
    if (open.some((x) => x.sub === sb && x.d1 <= d2 && x.d2 >= d1)) return json({ error: `${s.name} is already covering a branch in these days.` }, 400);
    if (open.some((x) => x.mgr === sb && x.d1 <= d2 && x.d2 >= d1)) return json({ error: `${s.name} is away in these days.` }, 400);
    const rec = { id: token(8), br, mgr, sub: sb, d1, d2, by: me.name, at: Date.now() };
    L.push(rec); await kvSet(env, `x:sched:sub:${me.co}`, JSON.stringify(L.filter((x) => !x.end || Date.now() - x.end < 90 * 864e5).slice(-200))).run();
    return json({ ok: true, rec, plink: await plinkOf(env, me.co, sb, false) });
  }
  if (act === 'active') {   // { e, on }
    const e = str(body.e, 20), x = await env.DB.prepare('SELECT id, br FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, e).first();
    if (!x) return json({ error: 'Employee not found' }, 404);
    const M = await offMap(env, me.co);
    if (!body.on) {   // one in charge must stay active in the branch
      const others = (await env.DB.prepare(`SELECT id FROM stf_emp WHERE co=? AND act=1 AND br=? AND id<>? AND job IN ('Branch In charge', 'BI')`).bind(me.co, x.br, e).all()).results;
      const away = new Set(subLive(await subList(env, me.co)).map((s) => s.mgr));
      if (!others.some((o) => !M[o.id] && !away.has(o.id))) return json({ error: 'One branch in charge must stay active in this branch.' }, 400);
    }
    if (body.on) delete M[e]; else M[e] = { by: me.name, at: Date.now() };
    await kvSet(env, `x:sched:bioff:${me.co}`, JSON.stringify(M)).run();
    return json({ ok: true });
  }
  if (act === 'subend') {
    const L = await subList(env, me.co), x = L.find((y) => y.id === str(body.id, 12) && !y.end);
    if (!x) return json({ error: 'Not found' }, 404);
    x.end = Date.now(); x.endBy = me.name; await kvSet(env, `x:sched:sub:${me.co}`, JSON.stringify(L)).run();
    return json({ ok: true });
  }
  if (act === 'plink' || act === 'unbind') {
    const e = str(body.e, 20);
    const x = await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, e).first();
    if (!x) return json({ error: 'Employee not found' }, 404);
    if (act === 'plink') return json({ ok: true, plink: await plinkOf(env, me.co, e, true) });
    const tok = await plinkOf(env, me.co, e, false), rec = await plinkRec(env, tok);
    if (rec) { rec.dev = ''; await env.DB.batch([kvSet(env, `x:sched:pt:${tok}`, JSON.stringify(rec)), env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:sched:fail:p:${tok}`)]); }
    return json({ ok: true });
  }
  if (act === 'pin') {
    const br = str(body.br, 20);
    if (!brs.some((b) => b.id === br)) return json({ error: 'Branch not found' }, 404);
    return json({ ok: true, pin: await pinOf(env, me.co, br, true) });
  }
  if (act === 'save') {
    const d = str(body.d, 10), br = str(body.br, 20);
    if (!isDay(d)) return json({ error: 'Check the date' }, 400);
    if (!brs.some((b) => b.id === br)) return json({ error: 'Branch not found' }, 404);
    { const r = await saveDays(env, me.co, d, body.days, br, body.rows, me.name, addDays(kwDay(), -31), addDays(kwDay(), 62)); if (r.status === 200 && body.keys) await saveKeys(env, me.co, d, br, body.keys); return r; }
  }
  return json({ error: 'Unknown action' }, 404);
}

// 🌴 annual leave plan: each branch in charge writes every employee's leave From – To from their own link.
// Open (no lock, no limits); the only warning is two leaves on the same days in one branch (shown on the pages).
// The manager saves (as often as needed) → the office (system admin) checks and approves → it locks on the manager's link;
// after that only the admin can change it from the system page (or open it again for the manager).
// x:lp:<co>:<year>:<br> → { by, at, rows: { <emp>: { p: [[from, to], …], n } }, ok: { by, at } | null, edits: [{ by, at }] }
export const LP_YEAR = 2027;
// 🌴 approved leave-plan periods for the company: { <emp>: [[from, to], …] } (only branches the admin approved)
async function lpApproved(env, co) {
  const out = {};
  try {
    const r = await env.DB.prepare('SELECT v FROM kv WHERE k >= ? AND k < ?').bind(`x:lp:${co}:`, `x:lp:${co}:\uffff`).all();
    for (const x of r.results) { let o; try { o = JSON.parse(x.v); } catch (e) { continue; } if (!o || !o.ok) continue;
      for (const [e, v] of Object.entries(o.rows || {})) for (const pr of (v && v.p) || []) if (Array.isArray(pr) && isDay(pr[0]) && isDay(pr[1])) (out[e] = out[e] || []).push([pr[0], pr[1]]); }
  } catch (e) {}
  // 🙋 annual leave asked from the employee's link and approved by the admin
  for (const r of await reqList(env, co)) if (r.k === 'annual' && r.st === 'ok') (out[r.e] = out[r.e] || []).push([r.d1, r.d2]);
  return out;
}
const planOn = (P, e, d) => (P[e] || []).find(([a, b]) => a <= d && b >= d) || null;
async function lpRec(env, co, year, br) { try { return JSON.parse((await kvGet(env, `x:lp:${co}:${year}:${br}`)) || 'null') || { rows: {} }; } catch (e) { return { rows: {} }; } }
// a real calendar day (31/02 or 00/05 are refused)
const realDay = (s) => isDay(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
function lpClean(r, year) {
  const p = (Array.isArray(r && r.p) ? r.p : []).slice(0, 3)
    .filter((x) => Array.isArray(x) && realDay(x[0]) && realDay(x[1]) && x[0] <= x[1] && x[0].slice(0, 4) === String(year) && x[1] <= `${year + 1}-01-31` && x[1] <= addDays(x[0], 119))
    .map((x) => [x[0], x[1]]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  // no: the employee chose not to take leave this year (only when no period is written)
  return { p, n: String((r && r.n) || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80), ...(!p.length && r && r.no ? { no: true } : {}) };
}
function lpMerge(old, sent, ids, year) {
  const rows = { ...(old || {}) };
  for (const [id, r] of Object.entries(sent || {})) { if (!ids.has(id)) continue; const c = lpClean(r, year); if (c.p.length || c.n || c.no) rows[id] = c; else delete rows[id]; }
  return rows;
}
function lpHol(hol, year) { const o = {}; for (const [d, n] of Object.entries(hol)) if (d.startsWith(String(year)) || d.startsWith(String(year + 1) + '-01')) o[d] = n; return o; }
// the branch in charge's link: GET their branch's staff and plan · POST { rows } saves it
async function lpLink(env, req, co, br, byName) {
  const year = LP_YEAR, key = `x:lp:${co}:${year}:${br}`;
  const st = await env.DB.prepare('SELECT id, code, name, job FROM stf_emp WHERE co=? AND act=1 AND br=? ORDER BY CAST(code AS INTEGER), name').bind(co, br).all();
  const ids = new Set(st.results.map((e) => e.id));
  const rec = await lpRec(env, co, year, br);
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    if (rec.ok) return json({ error: 'The office approved this plan. Only the office can change it now.', approved: rec.ok }, 423);
    if (!body.rows || typeof body.rows !== 'object') return json({ error: 'Nothing to save.' }, 400);
    const rows = lpMerge(rec.rows, body.rows, ids, year);
    const out = { ...rec, by: byName, at: new Date().toISOString(), rows, ok: null };
    await kvSet(env, key, JSON.stringify(out)).run();
    return json({ ok: true, at: out.at });
  }
  return json({ year, staff: st.results, rows: rec.rows || {}, by: rec.by || '', at: rec.at || '', approved: rec.ok || null, holidays: lpHol(await holidays(env, co), year) });
}
// the office page: every branch, every employee, every plan
async function lpAll(env, co, brs, me) {
  const year = LP_YEAR;
  const [st, recs, hol] = await Promise.all([
    env.DB.prepare('SELECT id, code, name, job, br FROM stf_emp WHERE co=? AND act=1 AND br<>\'\' ORDER BY CAST(code AS INTEGER), name').bind(co).all(),
    env.DB.prepare('SELECT k, v FROM kv WHERE k LIKE ?').bind(`x:lp:${co}:${year}:%`).all(),
    holidays(env, co),
  ]);
  const plans = {};
  for (const r of recs.results) { try { const o = JSON.parse(r.v); plans[r.k.split(':').pop()] = { by: o.by || '', at: o.at || '', rows: o.rows || {} }; } catch (e) {} }
  for (const r of recs.results) { const b = r.k.split(':').pop(); try { plans[b].ok = JSON.parse(r.v).ok || null; plans[b].edits = (JSON.parse(r.v).edits || []).slice(-3); } catch (e) {} }
  // 📣 each branch's Branch In charge with phone and personal link (to remind them on WhatsApp)
  const mgrs = {};
  if (me.edit) {
    const bi = (await env.DB.prepare(`SELECT id, br, name, phone FROM stf_emp WHERE co=? AND act=1 AND job IN ('Branch In charge', 'BI') ORDER BY ord, name`).bind(co).all()).results;
    await Promise.all(bi.map(async (x) => { (mgrs[x.br] = mgrs[x.br] || []).push({ id: x.id, name: x.name || '', phone: x.phone || '', plink: await plinkOf(env, co, x.id, false) }); }));
    { const OFF = await offMap(env, co); for (const k in mgrs) mgrs[k] = mgrs[k].filter((x) => !OFF[x.id]); }
    await withSubs(env, co, mgrs);
  }
  return json({ year, branches: brs, staff: st.results, plans, holidays: lpHol(hol, year), canEdit: !!me.admin, mgrs });
}
// the system admin only: approve a branch's plan (locks it on the manager's link), open it again, or change it
async function lpAdminPost(env, req, me, brs) {
  if (!me.admin) return json({ error: 'Only the system admin can approve or change the leave plan.' }, 403);
  const year = LP_YEAR, body = await req.json().catch(() => ({})), br = String(body.br || '');
  if (!brs.some((b) => b.id === br)) return json({ error: 'Branch not found.' }, 400);
  const key = `x:lp:${me.co}:${year}:${br}`, rec = await lpRec(env, me.co, year, br), now = new Date().toISOString();
  if (body.act === 'approve') { if (!Object.keys(rec.rows || {}).length) return json({ error: 'This branch has not sent its plan yet.' }, 400); rec.ok = { by: me.name, at: now }; }
  else if (body.act === 'reopen') rec.ok = null;
  else if (body.act === 'save') {
    const st = await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND act=1 AND br=?').bind(me.co, br).all();
    rec.rows = lpMerge(rec.rows, body.rows, new Set(st.results.map((e) => e.id)), year);
    rec.edits = (rec.edits || []).concat([{ by: me.name, at: now }]).slice(-20);
  } else return json({ error: 'Unknown action.' }, 400);
  await kvSet(env, key, JSON.stringify({ rows: {}, ...rec })).run();
  return json({ ok: true, approved: rec.ok || null });
}

// 🔁 moving an employee to another branch: what they did at their branch this month, the balance that moves with them
// (it stays on the employee and keeps counting) and the schedule days ahead at the old branch (those move too).
// x:mv:<co>:<stf_hist id> → { n, wo, hrs, days, workM, extraM, off } — kept with each transfer for the report
export async function moveInfo(env, co, id) {
  const e = await env.DB.prepare('SELECT id, br, wo, hrs FROM stf_emp WHERE co=? AND id=? AND act=1').bind(co, id).first();
  if (!e) return null;
  const today = kwDay(), m0 = today.slice(0, 7) + '-01';
  const [rows, ahead, rb] = await Promise.all([
    env.DB.prepare('SELECT d, s, t, s2, t2, off, br FROM stf_sched WHERE co=? AND e=? AND d>=? AND d<=?').bind(co, id, m0, today).all(),
    env.DB.prepare('SELECT d FROM stf_sched WHERE co=? AND e=? AND d>? AND br=? ORDER BY d LIMIT 40').bind(co, id, today, e.br).all(),
    runBal(env, co, [e], today),
  ]);
  const mn = (a, b) => { if (!a || !b) return 0; const [h1, n1] = a.split(':').map(Number), [h2, n2] = b.split(':').map(Number); let x = h2 * 60 + n2 - (h1 * 60 + n1); if (x <= 0) x += 1440; return x; };
  const o = { from: e.br, m0, today, days: 0, workM: 0, extraM: 0, off: 0 };
  for (const r of rows.results) {
    if ((r.br || e.br) !== e.br) continue;
    if (r.off) { o.off++; continue; }
    const w = mn(r.s, r.t) + (r.s2 && r.t2 ? mn(r.s2, r.t2) : 0); if (!w) continue;
    o.days++; o.workM += w; if (w > 480) o.extraM += w - 480;
  }
  const b = rb[id] || {};
  return { ...o, wo: Math.round((b.wo ?? (+e.wo || 0)) * 100) / 100, hrs: Math.round((b.hrs ?? (+e.hrs || 0)) * 100) / 100, ahead: ahead.results.map((r) => r.d) };
}
// after the move: the days ahead go with them to the new branch; the summary is kept with the transfer
export async function moveDone(env, co, id, from, to, histId, info, note) {
  const st = [env.DB.prepare('UPDATE stf_sched SET br=? WHERE co=? AND e=? AND d>? AND br=?').bind(to, co, id, kwDay(), from)];
  if (info) { const { days, workM, extraM, off, wo, hrs } = info; st.push(kvSet(env, `x:mv:${co}:${histId}`, JSON.stringify({ n: String(note || '').slice(0, 120), days, workM, extraM, off, wo, hrs }))); }
  await env.DB.batch(st);
}

// 🔁 transfers of the last `days` days (newest first), for the WhatsApp picture on the staff list
export async function recentMoves(env, co, days) {
  const since = String(days) === '0' ? Date.parse(kwDay() + 'T00:00:00+03:00') : Date.now() - Math.min(62, Math.max(1, +days || 7)) * 864e5;
  const { results } = await env.DB.prepare(`SELECT h.id, h.e, h.at, h.a, h.b, h."by" by_, e.name, e.code, e.job, p.v prof FROM stf_hist h JOIN stf_emp e ON e.co=h.co AND e.id=h.e LEFT JOIN stf_prof p ON p.co=h.co AND p.e=h.e WHERE h.co=? AND h.k='transfer' AND h.at>=? ORDER BY h.at DESC LIMIT 200`).bind(co, since).all();
  const L = results || [], ks = L.map((x) => `x:mv:${co}:${x.id}`), info = {};
  if (ks.length) { const r = await env.DB.prepare(`SELECT k, v FROM kv WHERE k IN (${ks.map(() => '?').join(',')})`).bind(...ks).all(); for (const x of r.results || []) { try { info[x.k.split(':').pop()] = JSON.parse(x.v); } catch (y) {} } }
  return L.map((x) => { let p = {}; try { p = JSON.parse(x.prof || '{}') || {}; } catch (y) {} const i = info[x.id] || {};
    return { id: x.id, e: x.e, at: x.at, from: x.a, to: x.b, by: x.by_ || '', name: x.name, code: x.code, job: x.job || '', nat: p.nat || '', note: i.n || '', hrs: i.hrs ?? null, wo: i.wo ?? null }; });
}
// 🕘 one employee's history: joined, transfers (with what was kept then) and days lent to other branches (last 12 months)
export async function empHist(env, co, id) {
  const e = await env.DB.prepare('SELECT id, br FROM stf_emp WHERE co=? AND id=?').bind(co, id).first();
  if (!e) return null;
  const today = kwDay(), from = addDays(today, -365);
  const [h, rows] = await Promise.all([
    env.DB.prepare('SELECT id, at, k, a, b, "by" FROM stf_hist WHERE co=? AND e=? ORDER BY at').bind(co, id).all().then((r) => r.results).catch(() => []),
    env.DB.prepare('SELECT d, br, s, t, s2, t2, off FROM stf_sched WHERE co=? AND e=? AND d >= ? AND d <= ? ORDER BY d').bind(co, id, from, today).all().then((r) => r.results).catch(() => []),
  ]);
  const ids = h.filter((x) => x.k === 'transfer').map((x) => `x:mv:${co}:${x.id}`), info = {};
  if (ids.length) { const r = await env.DB.prepare(`SELECT k, v FROM kv WHERE k IN (${ids.map(() => '?').join(',')})`).bind(...ids).all(); for (const x of r.results) { try { info[x.k.split(':').pop()] = JSON.parse(x.v); } catch (y) {} } }
  const dayOf = (at) => new Date(at + 3 * 3600e3).toISOString().slice(0, 10);
  const tr = h.filter((x) => x.k === 'transfer');
  // the branch they belonged to on a day: walk the transfers
  const homeOn = (d) => { let b = tr.length ? tr[0].a : e.br; for (const x of tr) if (dayOf(x.at) < d) b = x.b; return b || e.br; };
  const mn = (a, b) => { if (!a || !b) return 0; const [h1, n1] = a.split(':').map(Number), [h2, n2] = b.split(':').map(Number); let x = h2 * 60 + n2 - (h1 * 60 + n1); if (x <= 0) x += 1440; return x; };
  const lent = []; let cur = null;
  for (const r of rows) {
    if (!r.br || r.br === homeOn(r.d) || r.off) continue;
    const m = mn(r.s, r.t) + (r.s2 && r.t2 ? mn(r.s2, r.t2) : 0);
    if (cur && cur.br === r.br && addDays(cur.d1, 1) >= r.d && r.d <= addDays(cur.d1, 2)) { cur.d1 = r.d; cur.days++; cur.m += m; }
    else { cur = { br: r.br, d0: r.d, d1: r.d, days: 1, m }; lent.push(cur); }
  }
  const cv = (await convList(env, co)).filter((c) => c.e === id).map((c) => ({ k: 'conv', d: c.d, ck: c.k, h: c.h, days: c.days, st: c.st, n: c.n, mgr: c.mgr ? c.mgr.by : '', adm: c.adm ? c.adm.by : '' }));
  const ev = cv.concat(h.map((x) => ({ k: x.k, d: dayOf(x.at), at: x.at, a: x.a || '', b: x.b || '', by: x.by || '', ...(info[x.id] ? { info: info[x.id] } : {}) })))
    .concat(lent.map((l) => ({ k: 'lent', d: l.d0, d1: l.d1, b: l.br, days: l.days, m: l.m })));
  ev.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  // 📁 the employee file: this month and the last 12 months from the schedule, balance now, documents
  const sum = (L) => { let w = 0, off = 0, m = 0, ex = 0; for (const r of L) { if (r.off) { off++; continue; } const x = mn(r.s, r.t) + (r.s2 && r.t2 ? mn(r.s2, r.t2) : 0); if (!x) continue; w++; m += x; ex += Math.max(0, x - 480); } return { w, off, m, ex }; };
  const m0 = today.slice(0, 7);
  let bal = null, prof = {}; try { const emp = await env.DB.prepare('SELECT id, wo, hrs FROM stf_emp WHERE co=? AND id=?').bind(co, id).first(); bal = (await runBal(env, co, [emp], today))[id] || null; } catch (x) {}
  try { prof = JSON.parse(((await env.DB.prepare('SELECT v FROM stf_prof WHERE co=? AND e=?').bind(co, id).first()) || {}).v || '{}') || {}; } catch (x) {}
  const docs = DOCS.filter(([k]) => isDay(prof[k])).map(([k, l]) => ({ what: l, d: prof[k], days: Math.round((Date.parse(prof[k]) - Date.parse(today)) / 864e5) }));
  const file = { month: sum(rows.filter((r) => r.d.startsWith(m0))), year: sum(rows), bal: bal ? { wo: bal.wo, hrs: bal.hrs } : null, docs, since: (h.find((x) => x.k === 'join') || {}).at || null };
  return { id, br: e.br, events: ev, file };
}
