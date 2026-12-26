// 📞 Calls (add-on): one log for every call — WhatsApp calls (read from the chats), the phone system (any system that
// can send a web notice per call: Twilio, 3CX, Zadarma, Yeastar, Asterisk… → /api/x/calls/hook/<co>/<key>), and calls
// the staff add by hand. Missed calls wait for a call back; a later outgoing call or WhatsApp answer to the same number
// closes them by itself. Only numbers, times and the call result are kept — never what was said.
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const KW = 3 * 3600e3, DAY = 864e5;
const kwDay = (t = Date.now()) => new Date(t + KW).toISOString().slice(0, 10);
const kwStart = (d) => Date.parse(d + 'T00:00:00+03:00');
const tail8 = (n) => String(n || '').replace(/\D/g, '').slice(-8);
const rid = (n = 24) => { const a = new Uint8Array(n); crypto.getRandomValues(a); const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; return [...a].map((x) => c[x % c.length]).join(''); };
const ST = ['new', 'ans', 'cb', 'replied', 'skip', 'out'];

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS cc_calls (co TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, src TEXT, dir TEXT, num TEXT, t8 TEXT, st TEXT, dur INTEGER, agent TEXT, ext TEXT, note TEXT, cid TEXT, by_ TEXT, done_at INTEGER, done_by TEXT, test INTEGER DEFAULT 0, PRIMARY KEY (co, id))`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS cc_calls_at ON cc_calls (co, at)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS cc_calls_t8 ON cc_calls (co, t8, st)`).run();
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
  const id = c.id || 'k' + Date.now().toString(36) + rid(4), t8 = tail8(c.num);
  const st = c.dir === 'out' ? 'out' : ST.includes(c.st) ? c.st : 'new';
  await env.DB.prepare(`INSERT OR IGNORE INTO cc_calls (co, id, at, src, dir, num, t8, st, dur, agent, ext, note, cid, by_, done_at, done_by, test) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(co, id, c.at || Date.now(), c.src || 'manual', c.dir === 'out' ? 'out' : 'in', S(c.num, 30), t8, st, c.dur || 0, S(c.agent, 60), S(c.ext, 20), S(c.note, 300), c.cid || null, S(c.by, 60), st === 'ans' ? c.at || Date.now() : null, st === 'ans' ? S(c.agent || c.by, 60) : null, c.test ? 1 : 0).run();
  if (c.dir === 'out') await closeByCallback(env, co, t8, c.at || Date.now(), c.agent || c.by, 'cb');
  return { id, st };
}
async function alertMissed(env, co, num, push) {
  const k = `x:cc:callalert:${co}`, old = pj(await kvGet(env, k), {}), now = Date.now();
  const n = (await env.DB.prepare(`SELECT count(*) n FROM cc_calls WHERE co=? AND st='new' AND dir='in' AND test=0 AND at>?`).bind(co, now - DAY).first() || {}).n || 0;
  const last = { id: 'call' + now, at: new Date(now).toISOString(), t: '📞 Missed call', b: `${num || 'Unknown number'} · ${n} missed call${n === 1 ? '' : 's'} waiting for a call back — open Calls` };
  await kvSet(env, k, { ...old, last, sent: old.sent && now - old.sent < 10 * 60e3 ? old.sent : now });
  if (push && !(old.sent && now - old.sent < 10 * 60e3)) await push(co).catch(() => {});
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
  return { dir: out ? 'out' : 'in', num: out ? to : from, st: out ? 'out' : missed ? 'new' : 'ans', dur, agent, ext, at, ref: pick(o, ['CallSid', 'call_id', 'callid', 'uniqueid', 'id', 'pbx_call_id', 'linkedid']) };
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
  if (r.st === 'new') await alertMissed(env, co, c.num, push);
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
        if (r.st === 'new') missed = m.phone || 'WhatsApp'; }
      if (maxId > from) await kvSet(env, k, String(maxId));
      // a WhatsApp answer after a missed call (same chat, or same number) closes it
      const { results: open } = await env.DB.prepare(`SELECT id, at, cid, t8 FROM cc_calls WHERE co=? AND st='new' AND dir='in' AND at>?`).bind(co, Date.now() - 7 * DAY).all();
      for (const c of open || []) {
        const ans = await env.DB.prepare(`SELECT m.at, m.by FROM ibx_msg m JOIN ibx_conv v ON v.co=m.co AND v.cid=m.cid WHERE m.co=? AND m.dir='out' AND m.kind<>'call' AND m.at>? AND (m.cid=? OR substr(replace(replace(v.phone,'+',''),' ',''),-8)=?) AND m.by IS NOT NULL AND m.by NOT IN ('🤖 AI','🤖 Auto') ORDER BY m.at LIMIT 1`).bind(co, c.at, c.cid || '', c.t8 || '-').first().catch(() => null);
        if (ans) await env.DB.prepare(`UPDATE cc_calls SET st='replied', done_at=?, done_by=? WHERE co=? AND id=? AND st='new'`).bind(ans.at, ans.by, co, c.id).run();
      }
      if (missed) await alertMissed(env, co, missed, push);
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
  return [`📞 Calls yesterday: ${r.i || 0} in · ${r.o || 0} out · ${r.m || 0} missed${open ? ` · ${open} still waiting for a call back` : ''}`];
}

export async function callsApi(req, env, me, url) {
  if (!canCalls(me)) return J({ error: 'No permission' }, 403);
  await ensure(env);
  const co = me.co, who = me.name || me.u, now = Date.now();
  if (req.method === 'GET') {
    const days = Math.min(92, Math.max(1, +url.searchParams.get('days') || 7)), from = kwStart(kwDay()) - (days - 1) * DAY;
    const { results } = await env.DB.prepare(`SELECT * FROM cc_calls WHERE co=? AND (at>=? OR st='new') ORDER BY at DESC LIMIT 2000`).bind(co, from).all();
    const L = (results || []).map((c) => ({ ...c, by: c.by_, by_: undefined }));
    const t8s = [...new Set(L.map((c) => c.t8).filter(Boolean))];
    const names = {}; if (t8s.length) { const { results: cv } = await env.DB.prepare(`SELECT cid, wname, name, phone FROM ibx_conv WHERE co=? AND phone IS NOT NULL AND phone<>''`).bind(co).all().catch(() => ({ results: [] })); for (const c of cv || []) { const t = tail8(c.phone); if (t && t8s.includes(t) && !names[t]) names[t] = { n: S(c.name || c.wname, 60), cid: c.cid }; } }
    const cfg = pj(await kvGet(env, `x:cc:calls:${co}`), {});
    return J({ calls: L, names, days, admin: !!me.admin, hook: me.admin && cfg.key ? `${url.origin}/api/x/calls/hook/${co}/${cfg.key}` : '', hookOn: !!cfg.key, me: who });
  }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.act === 'add') { const num = S(b.num, 30); if (tail8(num).length < 8) return J({ error: 'Type the phone number' }, 400);
    const at = b.at ? Date.parse(b.at) : now; if (!at || at > now + 60e3 || at < now - 30 * DAY) return J({ error: 'Bad time' }, 400);
    const r = await add(env, co, { src: 'manual', dir: b.dir === 'out' ? 'out' : 'in', num, st: b.dir === 'out' ? 'out' : b.st === 'ans' ? 'ans' : 'new', at, agent: who, by: who, note: b.note, dur: Math.max(0, Math.round(+b.dur || 0)) });
    return J({ ok: true, ...r }); }
  if (b.act === 'st') { const st = ['ans', 'cb', 'skip', 'new'].includes(b.st) ? b.st : ''; if (!st) return J({ error: 'Bad status' }, 400);
    await env.DB.prepare(`UPDATE cc_calls SET st=?, done_at=?, done_by=?, note=CASE WHEN ? <> '' THEN ? ELSE note END WHERE co=? AND id=? AND dir='in'`).bind(st, st === 'new' ? null : now, st === 'new' ? null : who, S(b.note, 300), S(b.note, 300), co, String(b.id || '')).run();
    return J({ ok: true }); }
  if (b.act === 'note') { await env.DB.prepare(`UPDATE cc_calls SET note=? WHERE co=? AND id=?`).bind(S(b.note, 300), co, String(b.id || '')).run(); return J({ ok: true }); }
  if (b.act === 'del') { if (!me.admin) return J({ error: 'Only the admin' }, 403); await env.DB.prepare(`DELETE FROM cc_calls WHERE co=? AND id=? AND (src='manual' OR test=1)`).bind(co, String(b.id || '')).run(); return J({ ok: true }); }
  if (b.act === 'hook') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const cfg = pj(await kvGet(env, `x:cc:calls:${co}`), {});
    if (b.off) delete cfg.key; else cfg.key = rid(28); await kvSet(env, `x:cc:calls:${co}`, cfg); return J({ ok: true, hook: cfg.key ? `${url.origin}/api/x/calls/hook/${co}/${cfg.key}` : '' }); }
  if (b.act === 'test') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const r = await add(env, co, { src: 'phone', dir: 'in', num: '+965 0000 0000', st: 'new', at: now, note: 'Test call', test: 1 }); return J({ ok: true, ...r }); }
  return J({ error: 'Unknown action' }, 400);
}
