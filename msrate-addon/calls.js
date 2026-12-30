// 📞 Calls (add-on): one log for every call — WhatsApp calls (read from the chats), the phone system (any system that
// can send a web notice per call: Twilio, 3CX, Zadarma, Yeastar, Asterisk… → /api/x/calls/hook/<co>/<key>), and calls
// the staff add by hand. Missed calls wait for a call back; a later outgoing call or WhatsApp answer to the same number
// closes them by itself. Only numbers, times and the call result are kept — never what was said.
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
import { binPut } from './tools.js';
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const KW = 3 * 3600e3, DAY = 864e5;
const kwDay = (t = Date.now()) => new Date(t + KW).toISOString().slice(0, 10);
const kwStart = (d) => Date.parse(d + 'T00:00:00+03:00');
const tail8 = (n) => String(n || '').replace(/\D/g, '').slice(-8);
const rid = (n = 24) => { const a = new Uint8Array(n); crypto.getRandomValues(a); const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; return [...a].map((x) => c[x % c.length]).join(''); };
const ST = ['new', 'ans', 'cb', 'replied', 'skip', 'out', 'blk'];
import { onShiftUsers } from './cc.js';
export const REASONS = ['rate', 'transfer', 'complaint', 'corp', 'account', 'other'];
const DEF = { sla: 15, assign: false, open: '08:00', close: '22:00', aTxt: 'Sorry we missed your call. We will call you back as soon as we open.' };
export async function cfgOf(env, co) { return { ...DEF, ...pj(await kvGet(env, `x:cc:calls:${co}`), {}) }; }
const hmOf = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };
export const after = (at, c) => { const d = new Date(at + KW), m = d.getUTCHours() * 60 + d.getUTCMinutes(), a = hmOf(c.open), b = hmOf(c.close); if (a == null || b == null || a === b) return false; return b > a ? m < a || m >= b : m < a && m >= b; };
async function mapsOf(env, co) { return { vip: pj(await kvGet(env, `x:cc:vip:${co}`), {}), block: pj(await kvGet(env, `x:cc:block:${co}`), {}) }; }

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS cc_calls (co TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, src TEXT, dir TEXT, num TEXT, t8 TEXT, st TEXT, dur INTEGER, agent TEXT, ext TEXT, note TEXT, cid TEXT, by_ TEXT, done_at INTEGER, done_by TEXT, test INTEGER DEFAULT 0, PRIMARY KEY (co, id))`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS cc_calls_at ON cc_calls (co, at)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS cc_calls_t8 ON cc_calls (co, t8, st)`).run();
  for (const c of ['own TEXT', 'rsn TEXT', 'ah INTEGER DEFAULT 0', 'esc INTEGER', 'tries INTEGER DEFAULT 0', 'msg INTEGER', 'res TEXT']) { try { await env.DB.prepare(`ALTER TABLE cc_calls ADD COLUMN ${c}`).run(); } catch (e) {} }
  ready = true;
}
export const canCalls = (me) => !!(me && (me.admin || (me.perms || []).includes('customers.dash') || (me.pages || []).includes('customers')));

// an incoming call closes nothing; an outgoing one (any source) closes the missed calls of that number
async function closeByCallback(env, co, t8, at, by, how) {
  if (!t8 || t8.length < 8) return 0;
  const r = await env.DB.prepare(`UPDATE cc_calls SET st=?, done_at=?, done_by=? WHERE co=? AND t8=? AND st='new' AND dir='in' AND at<=?`).bind(how, at, by || '', co, t8, at).run();
  return (r.meta && r.meta.changes) || 0;
}
async function add(env, co, c) {
  await ensure(env);
  const id = c.id || 'k' + Date.now().toString(36) + rid(4), t8 = tail8(c.num), at = c.at || Date.now(), out = c.dir === 'out';
  if ((await env.DB.prepare(`SELECT 1 x FROM cc_calls WHERE co=? AND id=?`).bind(co, id).first())) return { id, st: 'dup' };
  const cfg = await cfgOf(env, co), M = await mapsOf(env, co);
  let st = out ? 'out' : ST.includes(c.st) ? c.st : 'new', own = null;
  if (!out && t8 && M.block[t8]) st = 'blk';
  if (st === 'new' && cfg.assign && !c.test) { try { const { on } = await onShiftUsers(env, co); if (on.length) {
    const { results } = await env.DB.prepare(`SELECT own, count(*) n FROM cc_calls WHERE co=? AND st='new' AND dir='in' AND own IS NOT NULL GROUP BY own`).bind(co).all(); const n = Object.fromEntries((results || []).map((r) => [r.own, r.n]));
    own = on.slice().sort((a, b) => (n[a] || 0) - (n[b] || 0))[0]; } } catch (e) {} }
  const res = out ? (['ans', 'no', 'busy'].includes(c.res) ? c.res : 'ans') : null;
  await env.DB.prepare(`INSERT OR IGNORE INTO cc_calls (co, id, at, src, dir, num, t8, st, dur, agent, ext, note, cid, by_, done_at, done_by, test, own, rsn, ah, res) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(co, id, at, c.src || 'manual', out ? 'out' : 'in', S(c.num, 30), t8, st, c.dur || 0, S(c.agent, 60), S(c.ext, 20), S(c.note, 300), c.cid || null, S(c.by, 60), st === 'ans' ? at : null, st === 'ans' ? S(c.agent || c.by, 60) : null, c.test ? 1 : 0, own, REASONS.includes(c.rsn) ? c.rsn : null, !out && after(at, cfg) ? 1 : 0, res).run();
  if (out && t8) { if (res === 'ans') await closeByCallback(env, co, t8, at, c.agent || c.by, 'cb'); else await env.DB.prepare(`UPDATE cc_calls SET tries=COALESCE(tries,0)+1 WHERE co=? AND t8=? AND st='new' AND dir='in' AND at<=?`).bind(co, t8, at).run(); }
  let rep = 0; if (st === 'new' && t8) rep = (await env.DB.prepare(`SELECT count(*) n FROM cc_calls WHERE co=? AND t8=? AND st='new' AND dir='in' AND at>?`).bind(co, t8, at - DAY).first() || {}).n || 0;
  return { id, st, own, rep };
}
async function alertMissed(env, co, num, push, rep) {
  const k = `x:cc:callalert:${co}`, old = pj(await kvGet(env, k), {}), now = Date.now();
  const n = (await env.DB.prepare(`SELECT count(*) n FROM cc_calls WHERE co=? AND st='new' AND dir='in' AND test=0 AND at>?`).bind(co, now - DAY).first() || {}).n || 0;
  const last = rep >= 3 ? { id: 'call' + now, at: new Date(now).toISOString(), t: '🔁 Repeat caller', b: `${num || 'Unknown number'} called ${rep} times without an answer — call them back now` } : { id: 'call' + now, at: new Date(now).toISOString(), t: '📞 Missed call', b: `${num || 'Unknown number'} · ${n} missed call${n === 1 ? '' : 's'} waiting for a call back — open Calls` };
  await kvSet(env, k, { ...old, last, sent: old.sent && now - old.sent < 10 * 60e3 ? old.sent : now });
  if (push && (rep >= 3 || !(old.sent && now - old.sent < 10 * 60e3))) await push(co).catch(() => {});
}
export async function callAlert(env, co) { const st = pj(await kvGet(env, `x:cc:callalert:${co}`), {}); return st.last && Date.now() - Date.parse(st.last.at) < 3 * 3600e3 ? st.last : null; }

// 🌐 the phone system's notice: JSON, form or query string; common field names of the usual systems are understood
const pick = (o, keys) => { for (const k of keys) { const v = o[k] ?? o[k.toLowerCase()]; if (v != null && v !== '') return String(v); } return ''; };
export function readHook(o) {
  const dirRaw = pick(o, ['direction', 'Direction', 'call_direction', 'type', 'calltype', 'call_type', 'dir']).toLowerCase();
  const from = pick(o, ['from', 'From', 'caller', 'caller_id', 'callerid', 'CallerIDNum', 'src', 'callernumber', 'caller_number', 'number', 'phone', 'customer_number', 'remote']);
  const to = pick(o, ['to', 'To', 'called', 'callee', 'dst', 'destination', 'called_number', 'did']);
  const stRaw = pick(o, ['status', 'CallStatus', 'call_status', 'disposition', 'Disposition', 'result', 'state', 'event']).toLowerCase();
  const dur = Math.max(0, Math.round(+pick(o, ['duration', 'CallDuration', 'billsec', 'talk_time', 'talktime', 'call_duration', 'seconds']) || 0));
  const agent = pick(o, ['agent', 'extension_name', 'answered_by', 'user', 'agent_name', 'ext_name']), ext = pick(o, ['extension', 'ext', 'internal', 'agent_ext']);
  const atRaw = pick(o, ['time', 'timestamp', 'start', 'start_time', 'calldate', 'date', 'call_start']);
  const out = /out/.test(dirRaw);
  const missed = /miss|no.?answer|noanswer|busy|fail|cancel|abandon|unanswer|not.?answered|voicemail/.test(stRaw) || (!stRaw && !dur);
  let at = Date.now(); if (atRaw) { const n = +atRaw; const p = n > 1e12 ? n : n > 1e9 ? n * 1000 : Date.parse(atRaw.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(atRaw) ? '' : '+03:00')); if (p && Math.abs(p - Date.now()) < 7 * DAY) at = p; }
  return { dir: out ? 'out' : 'in', num: out ? to : from, st: out ? 'out' : missed ? 'new' : 'ans', res: out ? (/busy/.test(stRaw) ? 'busy' : missed ? 'no' : 'ans') : undefined, dur, agent, ext, at, ref: pick(o, ['CallSid', 'call_id', 'callid', 'uniqueid', 'id', 'pbx_call_id', 'linkedid']) };
}
export async function callsHook(req, env, url, co, key, push) {
  await ensure(env);
  const cfg = pj(await kvGet(env, `x:cc:calls:${co}`), {}); if (!cfg.key || key !== cfg.key) return J({ error: 'Not found' }, 404);
  let o = Object.fromEntries(url.searchParams);
  if (req.method === 'POST') { const ct = req.headers.get('Content-Type') || '', raw = (await req.text()).slice(0, 20000);
    if (/json/.test(ct) || /^\s*[\[{]/.test(raw)) { const j = pj(raw, {}); o = { ...o, ...(Array.isArray(j) ? j[0] || {} : j.data && typeof j.data === 'object' ? { ...j, ...j.data } : j) }; }
    else o = { ...o, ...Object.fromEntries(new URLSearchParams(raw)) }; }
  const c = readHook(o); if (!tail8(c.num)) return J({ ok: true, skipped: 'no number' });
  const id = c.ref ? 'p' + S(c.ref, 60).replace(/[^\w.-]/g, '') : undefined;
  const r = await add(env, co, { ...c, id, src: 'phone' });
  if (r.st === 'new') await alertMissed(env, co, c.num, push, r.rep);
  return J({ ok: true, id: r.id, st: r.st });
}

// ⏱ every 5 minutes: WhatsApp calls from the chats, and missed calls answered by a WhatsApp message
export async function callsTick(env, push) {
  const last = +(await kvGet(env, 'x:cc:calltick')) || 0; if (Date.now() - last < 5 * 60e3) return; await kvSet(env, 'x:cc:calltick', String(Date.now()));
  await ensure(env);
  const { results: cos } = await env.DB.prepare(`SELECT DISTINCT co FROM ibx_conv`).all().catch(() => ({ results: [] }));
  for (const { co } of cos || []) {
    try {
      const k = `x:cc:callwa:${co}`, from = +(await kvGet(env, k)) || 0;
      const { results } = await env.DB.prepare(`SELECT m.id, m.cid, m.dir, m.at, m.by, m.txt LIKE '%video%' v, c.phone FROM ibx_msg m LEFT JOIN ibx_conv c ON c.co=m.co AND c.cid=m.cid WHERE m.co=? AND m.kind='call' AND m.id>? ORDER BY m.id LIMIT 200`).bind(co, from).all();
      let maxId = from, missed = null;
      for (const m of results || []) { maxId = Math.max(maxId, m.id); if (!from && Date.now() - m.at > 2 * DAY) continue;   // first run: only the last 2 days
        const r = await add(env, co, { id: 'w' + m.id, at: m.at, src: 'wa', dir: m.dir === 'out' ? 'out' : 'in', num: m.phone || '', cid: m.cid, agent: m.by || '', note: m.v ? 'video' : '' });
        if (r.st === 'new') missed = [m.phone || 'WhatsApp', r.rep]; }
      if (maxId > from) await kvSet(env, k, String(maxId));
      // a WhatsApp answer after a missed call (same chat, or same number) closes it
      const { results: open } = await env.DB.prepare(`SELECT id, at, cid, t8 FROM cc_calls WHERE co=? AND st='new' AND dir='in' AND at>?`).bind(co, Date.now() - 7 * DAY).all();
      for (const c of open || []) {
        const ans = await env.DB.prepare(`SELECT m.at, m.by FROM ibx_msg m JOIN ibx_conv v ON v.co=m.co AND v.cid=m.cid WHERE m.co=? AND m.dir='out' AND m.kind<>'call' AND m.at>? AND (m.cid=? OR substr(replace(replace(v.phone,'+',''),' ',''),-8)=?) AND m.by IS NOT NULL AND m.by NOT IN ('🤖 AI','🤖 Auto') ORDER BY m.at LIMIT 1`).bind(co, c.at, c.cid || '', c.t8 || '-').first().catch(() => null);
        if (ans) await env.DB.prepare(`UPDATE cc_calls SET st='replied', done_at=?, done_by=? WHERE co=? AND id=? AND st='new'`).bind(ans.at, ans.by, co, c.id).run();
      }
      if (missed) await alertMissed(env, co, missed[0], push, missed[1]);
      // ⏰ past the call-back target: one alert per call
      const cfg = await cfgOf(env, co), lim = Date.now() - (+cfg.sla || 15) * 60e3;
      const { results: late } = await env.DB.prepare(`SELECT id, num, own FROM cc_calls WHERE co=? AND st='new' AND dir='in' AND test=0 AND esc IS NULL AND at<? AND at>?`).bind(co, lim, Date.now() - 2 * DAY).all();
      if ((late || []).length) { const L = late.filter((x) => !after(Date.now(), cfg));
        if (L.length) { await env.DB.batch(L.map((x) => env.DB.prepare(`UPDATE cc_calls SET esc=? WHERE co=? AND id=?`).bind(Date.now(), co, x.id)));
          const k2 = `x:cc:callalert:${co}`, o2 = pj(await kvGet(env, k2), {}); o2.last = { id: 'esc' + Date.now(), at: new Date().toISOString(), t: `⏰ ${L.length} missed call${L.length === 1 ? '' : 's'} past the ${cfg.sla} min target`, b: L.slice(0, 3).map((x) => `${x.num || '?'}${x.own ? ' (' + x.own + ')' : ''}`).join(' · ') + ' — not called back yet' };
          await kvSet(env, k2, o2); if (push) await push(co).catch(() => {}); } }
    } catch (e) {}
  }
}

// ☀️ the morning line: yesterday's calls
export async function callsYesterday(env, co) {
  try { await ensure(env); } catch (e) { return []; }
  const d0 = kwStart(kwDay()), from = d0 - DAY;
  const r = await env.DB.prepare(`SELECT count(*) n, sum(dir='in') i, sum(dir='out') o, sum(dir='in' AND st IN ('new','cb','replied','skip')) m, sum(dir='in' AND st='new') w FROM cc_calls WHERE co=? AND test=0 AND at>=? AND at<?`).bind(co, from, d0).first();
  const open = (await env.DB.prepare(`SELECT count(*) n FROM cc_calls WHERE co=? AND test=0 AND st='new' AND dir='in'`).bind(co).first() || {}).n || 0;
  if (!r || !r.n) return open ? [`📞 ${open} missed calls still waiting for a call back`] : [];
  r.m = r.m || 0;
  const L = [`📞 Calls yesterday: ${r.i || 0} in · ${r.o || 0} out · ${r.m || 0} missed${open ? ` · ${open} still waiting for a call back` : ''}`];
  if (new Date(Date.now() + KW).getUTCDay() === 0) { const w = await env.DB.prepare(`SELECT sum(dir='in') i, sum(dir='in' AND st='ans') a, sum(dir='in' AND st IN ('cb','replied') AND done_at-at<=?) s, sum(dir='in' AND st NOT IN ('ans','blk')) m FROM cc_calls WHERE co=? AND test=0 AND at>=? AND at<?`).bind((+(await cfgOf(env, co)).sla || 15) * 60e3, co, d0 - 7 * DAY, d0).first();
    if (w && w.i) L.push(`📊 Last week: ${w.i} calls in · ${Math.round((w.a / w.i) * 100)}% answered · ${w.m ? Math.round((w.s / w.m) * 100) : 100}% of missed called back on time`); }
  return L;
}

export async function callsApi(req, env, me, url) {
  if (!canCalls(me)) return J({ error: 'No permission' }, 403);
  await ensure(env);
  const co = me.co, who = me.name || me.u, now = Date.now();
  if (req.method === 'GET' && url.searchParams.get('num')) {
    const t8 = tail8(url.searchParams.get('num')); if (t8.length < 8) return J({ error: 'Bad number' }, 400);
    const { results: cl } = await env.DB.prepare(`SELECT id, at, src, dir, num, st, dur, agent, note, rsn, res, done_by, done_at FROM cc_calls WHERE co=? AND t8=? ORDER BY at DESC LIMIT 100`).bind(co, t8).all();
    const { results: cv } = await env.DB.prepare(`SELECT cid, name, wname, phone, last_at, done, who, tag FROM ibx_conv WHERE co=? AND phone IS NOT NULL AND substr(replace(replace(replace(phone,'+',''),' ',''),'-',''),-8)=? ORDER BY last_at DESC LIMIT 5`).bind(co, t8).all().catch(() => ({ results: [] }));
    const MP = await mapsOf(env, co);
    return J({ t8, calls: cl || [], chats: (cv || []).map((c) => ({ cid: c.cid, name: S(c.name || c.wname, 60), last_at: c.last_at, done: c.done, who: c.who, tag: S(c.tag, 40) })), vip: !!MP.vip[t8], block: MP.block[t8] || null });
  }
  if (req.method === 'GET') {
    const days = Math.min(92, Math.max(1, +url.searchParams.get('days') || 7)), from = kwStart(kwDay()) - (days - 1) * DAY;
    const { results } = await env.DB.prepare(`SELECT * FROM cc_calls WHERE co=? AND (at>=? OR st='new') ORDER BY at DESC LIMIT 2000`).bind(co, from).all();
    const L = (results || []).map((c) => ({ ...c, by: c.by_, by_: undefined }));
    const t8s = [...new Set(L.map((c) => c.t8).filter(Boolean))];
    const names = {}; if (t8s.length) { const { results: cv } = await env.DB.prepare(`SELECT cid, wname, name, phone FROM ibx_conv WHERE co=? AND phone IS NOT NULL AND phone<>''`).bind(co).all().catch(() => ({ results: [] })); for (const c of cv || []) { const t = tail8(c.phone); if (t && t8s.includes(t) && !names[t]) names[t] = { n: S(c.name || c.wname, 60), cid: c.cid }; } }
    const cfg = await cfgOf(env, co), MP = await mapsOf(env, co), team = await onShiftUsers(env, co).catch(() => ({ on: [], users: [] }));
    const { results: prev } = await env.DB.prepare(`SELECT at, dir, st, dur, done_at, ah FROM cc_calls WHERE co=? AND test=0 AND at>=? AND at<? LIMIT 5000`).bind(co, from - days * DAY, from).all();
    return J({ calls: L, prev: prev || [], names, days, admin: !!me.admin, hook: me.admin && cfg.key ? `${url.origin}/api/x/calls/hook/${co}/${cfg.key}` : '', hookOn: !!cfg.key, me: me.u, cfg: { sla: cfg.sla, assign: !!cfg.assign, open: cfg.open, close: cfg.close, aTxt: cfg.aTxt }, vip: MP.vip, block: MP.block, team, reasons: REASONS });
  }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.act === 'add') { const num = S(b.num, 30); if (tail8(num).length < 8) return J({ error: 'Type the phone number' }, 400);
    const at = b.at ? Date.parse(b.at) : now; if (!at || at > now + 60e3 || at < now - 30 * DAY) return J({ error: 'Bad time' }, 400);
    const r = await add(env, co, { src: 'manual', dir: b.dir === 'out' ? 'out' : 'in', num, st: b.dir === 'out' ? 'out' : b.st === 'ans' ? 'ans' : 'new', at, agent: who, by: who, note: b.note, rsn: b.rsn, res: b.res, dur: Math.max(0, Math.round(+b.dur || 0)) });
    return J({ ok: true, ...r }); }
  if (b.act === 'st') { const st = ['ans', 'cb', 'skip', 'new'].includes(b.st) ? b.st : ''; if (!st) return J({ error: 'Bad status' }, 400);
    await env.DB.prepare(`UPDATE cc_calls SET st=?, done_at=?, done_by=?, note=CASE WHEN ? <> '' THEN ? ELSE note END WHERE co=? AND id=? AND dir='in'`).bind(st, st === 'new' ? null : now, st === 'new' ? null : who, S(b.note, 300), S(b.note, 300), co, String(b.id || '')).run();
    return J({ ok: true }); }
  if (b.act === 'log') {   // the result of a call made from the page's call button
    const num = S(b.num, 30); if (tail8(num).length < 8) return J({ error: 'Type the phone number' }, 400);
    const r = await add(env, co, { src: 'manual', dir: 'out', num, res: b.res, at: now, agent: who, by: who, note: b.note, rsn: b.rsn, dur: Math.max(0, Math.round(+b.dur || 0)) });
    return J({ ok: true, ...r }); }
  if (b.act === 'rsn') { await env.DB.prepare(`UPDATE cc_calls SET rsn=?, note=CASE WHEN ? <> '' THEN ? ELSE note END WHERE co=? AND id=?`).bind(REASONS.includes(b.rsn) ? b.rsn : null, S(b.note, 300), S(b.note, 300), co, String(b.id || '')).run(); return J({ ok: true }); }
  if (b.act === 'own') { const ids = String(b.ids || '').split(',').filter(Boolean).slice(0, 50), u = S(b.u, 60) || null;
    if (ids.length) await env.DB.batch(ids.map((id) => env.DB.prepare(`UPDATE cc_calls SET own=? WHERE co=? AND id=? AND st='new'`).bind(u, co, id))); return J({ ok: true }); }
  if (b.act === 'vip' || b.act === 'block') { const t8 = tail8(b.num); if (t8.length < 8) return J({ error: 'Bad number' }, 400); if (b.act === 'block' && !me.admin) return J({ error: 'Only the admin' }, 403);
    const k = `x:cc:${b.act}:${co}`, M = pj(await kvGet(env, k), {}); if (b.on) M[t8] = b.act === 'vip' ? 1 : { num: S(b.num, 30), note: S(b.note, 100), by: who, at: now }; else delete M[t8]; await kvSet(env, k, M);
    if (b.act === 'block' && b.on) await env.DB.prepare(`UPDATE cc_calls SET st='blk' WHERE co=? AND t8=? AND st='new'`).bind(co, t8).run();
    return J({ ok: true }); }
  if (b.act === 'cfg') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const C = pj(await kvGet(env, `x:cc:calls:${co}`), {});
    if (b.sla != null) { const v = Math.round(+b.sla); if (!(v >= 1 && v <= 1440)) return J({ error: 'Target: 1 to 1440 minutes' }, 400); C.sla = v; }
    if (b.assign != null) C.assign = !!b.assign;
    for (const f of ['open', 'close']) if (b[f] != null) { if (hmOf(b[f]) == null) return J({ error: 'Bad time' }, 400); C[f] = b[f]; }
    if (b.aTxt != null) C.aTxt = S(b.aTxt, 500) || DEF.aTxt;
    await kvSet(env, `x:cc:calls:${co}`, C); return J({ ok: true }); }
  if (b.act === 'msg') { const ids = String(b.ids || '').split(',').filter(Boolean).slice(0, 50); if (ids.length) await env.DB.batch(ids.map((id) => env.DB.prepare(`UPDATE cc_calls SET msg=? WHERE co=? AND id=?`).bind(now, co, id))); return J({ ok: true }); }
  if (b.act === 'note') { await env.DB.prepare(`UPDATE cc_calls SET note=? WHERE co=? AND id=?`).bind(S(b.note, 300), co, String(b.id || '')).run(); return J({ ok: true }); }
  if (b.act === 'del') { if (!me.admin) return J({ error: 'Only the admin' }, 403);
    { const row = await env.DB.prepare(`SELECT * FROM cc_calls WHERE co=? AND id=? AND (src='manual' OR test=1)`).bind(co, String(b.id || '')).first(); if (row) await binPut(env, co, me, 'call', `Call ${row.num || ''} ${new Date(row.at + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')}`, { rows: [{ t: 'cc_calls', row }] }); }
    await env.DB.prepare(`DELETE FROM cc_calls WHERE co=? AND id=? AND (src='manual' OR test=1)`).bind(co, String(b.id || '')).run(); return J({ ok: true }); }
  if (b.act === 'hook') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const cfg = pj(await kvGet(env, `x:cc:calls:${co}`), {});
    if (b.off) delete cfg.key; else cfg.key = rid(28); await kvSet(env, `x:cc:calls:${co}`, cfg); return J({ ok: true, hook: cfg.key ? `${url.origin}/api/x/calls/hook/${co}/${cfg.key}` : '' }); }
  if (b.act === 'test') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const r = await add(env, co, { src: 'phone', dir: 'in', num: '+965 0000 0000', st: 'new', at: now, note: 'Test call', test: 1 }); return J({ ok: true, ...r }); }
  return J({ error: 'Unknown action' }, 400);
}
