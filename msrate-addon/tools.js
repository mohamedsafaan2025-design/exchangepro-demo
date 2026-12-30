// 🗑 recycle bin · 🐞 problem reports · 🌙 end-of-day report (admin)
const P = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const S = (v, n) => String(v == null ? '' : v).slice(0, n);
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const KW = 3 * 3600e3, DAY = 864e5;
const kwDay = (t = Date.now()) => new Date(t + KW).toISOString().slice(0, 10);
const KEEP = 30 * DAY, MAXB = 1.6e6;

// ---------- 🗑 recycle bin ----------
// before something is deleted: keep the keys it lives in, the list items that point to it, and table rows, for 30 days
// keys: ['x:rem:1001:2026-12-30', …]   lists: [{ k, item }] (the item goes back into the JSON list at k)   rows: [{ t, row }]
export async function binPut(env, co, me, kind, title, { keys = [], lists = [], rows = [] } = {}) {
  try {
    const K = []; for (const k of keys) { const v = await kvGet(env, k); if (v != null) K.push([k, v]); }
    let size = K.reduce((a, [, v]) => a + v.length, 0) + JSON.stringify(lists).length + JSON.stringify(rows).length, part = false;
    while (size > MAXB && K.length) { K.sort((a, b) => b[1].length - a[1].length); size -= K.shift()[1].length; part = true; }   // too big: the biggest files are left out
    const id = uid('b'), x = { id, kind: S(kind, 20), title: S(title, 140), by: S((me && (me.name || me.u)) || 'System', 60), at: Date.now(), keys: K, lists, rows, part };
    const ik = `x:bin:idx:${co}`, I = P(await kvGet(env, ik), []);
    await kvPut(env, `x:bin:${co}:${id}`, x);
    I.unshift({ id, kind: x.kind, title: x.title, by: x.by, at: x.at, size, part });
    const now = Date.now(), keep = [], drop = []; for (const y of I) (now - y.at < KEEP && keep.length < 300 ? keep : drop).push(y);
    for (const y of drop) await env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:bin:${co}:${y.id}`).run();
    await kvPut(env, ik, keep);
  } catch (e) {}
}
async function binRestore(env, co, id) {
  const x = P(await kvGet(env, `x:bin:${co}:${id}`), null); if (!x) return 'This item is not in the bin any more';
  for (const [k] of x.keys) if ((await kvGet(env, k)) != null) return 'Something with the same name is there now: restoring it would overwrite it. Delete the new one first.';
  for (const [k, v] of x.keys) await kvPut(env, k, v);
  for (const l of x.lists || []) { const L = P(await kvGet(env, l.k), []); if (!Array.isArray(L)) continue; const same = (a) => JSON.stringify(a) === JSON.stringify(l.item) || (a && l.item && a.id && a.id === l.item.id);
    if (!L.some(same)) { L.push(l.item); if (typeof l.item === 'string') L.sort().reverse(); } await kvPut(env, l.k, L); }
  for (const r of x.rows || []) { const cols = Object.keys(r.row || {}).filter((c) => /^\w+$/.test(c)); if (!/^\w+$/.test(r.t) || !cols.length) continue;
    await env.DB.prepare(`INSERT OR IGNORE INTO ${r.t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...cols.map((c) => r.row[c])).run(); }
  await binDrop(env, co, id); return '';
}
async function binDrop(env, co, id) {
  const ik = `x:bin:idx:${co}`; await env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:bin:${co}:${id}`).run();
  await kvPut(env, ik, P(await kvGet(env, ik), []).filter((y) => y.id !== id));
}

// ---------- 🌙 end-of-day report ----------
export async function eodOf(env, co, d) {
  const t0 = Date.parse(d + 'T00:00:00Z') - KW, t1 = t0 + DAY, inDay = (t) => t >= t0 && t < t1, yd = kwDay(t0 - 1);
  const out = { d, at: Date.now() };
  // 👥 activity
  try { const r = await env.DB.prepare('SELECT "by" b, path p FROM sys_act WHERE co=? AND at>=? AND at<?').bind(co, t0, t1).all(), A = r.results || [], G = {};
    const area = (p) => (/ratelist|rate/.test(p) ? 'Rates' : /soc/.test(p) ? 'Social' : /rem/.test(p) ? 'Finance' : /corp|creg/.test(p) ? 'Corporate' : /sched|staff|hr/.test(p) ? 'Staff' : /cc|call|inbox|customer/.test(p) ? 'Customer care' : 'Other');
    A.forEach((x) => { const g = area(String(x.p)); G[g] = (G[g] || 0) + 1; });
    out.act = { n: A.length, people: new Set(A.map((x) => x.b)).size, areas: Object.entries(G).sort((a, b) => b[1] - a[1]) }; } catch (e) {}
  // 💱 rate list
  { const r = P(await kvGet(env, `co:${co}:ratelist`), {}), at = Date.parse(r.at || '') || 0; out.rates = { changed: inDay(at), at: at || null, by: S(r.by, 60) }; }
  // 📣 social
  { const L = P(await kvGet(env, `x:soc:jobs:${co}`), []); const ok = L.filter((j) => ['ok', 'part'].includes(j.st) && inDay(j.done || j.when || j.at)), bad = L.filter((j) => j.st === 'err' && inDay(j.at));
    out.social = { posted: ok.length, failed: bad.length, wait: L.filter((j) => j.st === 'review').length, sched: L.filter((j) => j.st === 'sched').length }; }
  // 💵 finance: the branch report of the day before (it is entered in the morning)
  { const x = P(await kvGet(env, `x:rem:${co}:${yd}`), null); if (x && Array.isArray(x.rows)) { let inc = 0, tr = 0; x.rows.forEach((r) => { inc += +r.inc || 0; tr += +r.tr || 0; }); out.fin = { d: yd, in: true, br: x.rows.length, inc: Math.round(inc * 1000) / 1000, tr }; } else out.fin = { d: yd, in: false }; }
  // 🏢 corporate quotes
  { const Q = P(await kvGet(env, `x:corp:q:${co}`), []), q = Q.filter((x) => inDay(Date.parse(x.at || '') || +x.at || 0)); out.corp = { quotes: q.length, accepted: q.filter((x) => x.st === 'accepted').length }; }
  // 🗓 staff requests waiting for the admin
  { const R = P(await kvGet(env, `x:sched:req:${co}`), []); out.staff = { waiting: R.filter((x) => x.st === 'adm').length, newToday: R.filter((x) => inDay(+x.at || Date.parse(x.at || '') || 0)).length }; }
  // 🎧 calls
  try { const c = await env.DB.prepare("SELECT COUNT(*) n, SUM(CASE WHEN st='missed' THEN 1 ELSE 0 END) m FROM cc_calls WHERE co=? AND at>=? AND at<? AND (test IS NULL OR test=0)").bind(co, t0, t1).first(); out.calls = { n: +(c && c.n) || 0, missed: +(c && c.m) || 0 }; } catch (e) {}
  // 🩺 health
  { const I = P(await kvGet(env, `x:health:inc:${co}`), []); out.health = { inc: I.filter((x) => inDay(x.from)).length, open: [...new Set(I.filter((x) => !x.to).map((x) => x.p))] }; }
  // 🛡 security counts
  { const x = P(await kvGet(env, `x:sday:${co}:${d}`), {}); out.sec = { del: +x.del || 0, fail: +x.fail || 0, newdev: +x.newdev || 0, perm: +x.perm || 0, dl: +x.dl || 0 }; }
  // 🗑 bin & 🐞 problems
  { const I = P(await kvGet(env, `x:bin:idx:${co}`), []); out.bin = I.filter((y) => inDay(y.at)).length; const B = P(await kvGet(env, `x:bug:${co}`), []); out.bugs = B.filter((y) => inDay(y.at)).length; out.bugsOpen = B.filter((y) => !y.done).length; }
  return out;
}
export function eodText(r) {
  const dm = (d) => d.split('-').reverse().map((x, i) => (i === 2 ? x.slice(2) : x)).join('/'), L = [`🌙 End of day · ${dm(r.d)}`];
  if (r.act) L.push(`👥 ${r.act.n} actions by ${r.act.people} people${r.act.areas.length ? ' (' + r.act.areas.slice(0, 4).map(([a, n]) => `${a} ${n}`).join(', ') + ')' : ''}`);
  L.push(r.rates.changed ? `💱 Rate list changed${r.rates.by ? ' by ' + r.rates.by : ''}` : '💱 Rate list not changed today');
  L.push(`📣 Social: ${r.social.posted} posted${r.social.failed ? `, ${r.social.failed} failed` : ''}${r.social.wait ? `, ${r.social.wait} waiting approval` : ''}`);
  L.push(r.fin.in ? `💵 Finance ${dm(r.fin.d)}: ${r.fin.br} branches · income ${r.fin.inc.toLocaleString('en-US', { minimumFractionDigits: 3 })} KWD · ${r.fin.tr.toLocaleString('en-US')} transactions` : `💵 Finance ${dm(r.fin.d)}: report not entered`);
  if (r.corp.quotes) L.push(`🏢 Corporate: ${r.corp.quotes} quotes, ${r.corp.accepted} accepted`);
  if (r.calls) L.push(`🎧 Calls: ${r.calls.n}${r.calls.missed ? `, ${r.calls.missed} missed` : ''}`);
  if (r.staff.waiting || r.staff.newToday) L.push(`🗓 Staff requests: ${r.staff.newToday} new, ${r.staff.waiting} waiting for you`);
  L.push(r.health.open.length ? `🩺 Still stopped: ${r.health.open.map((x) => ({ wa: 'WhatsApp', comps: 'Competitor rates', meta: 'Facebook & Instagram', errors: 'Errors', timer: 'Timer', backup: 'Backup' }[x] || x)).join(', ')}` : r.health.inc ? `🩺 ${r.health.inc} incidents today, all back` : '🩺 No incidents');
  const s = r.sec, sx = [s.del && `${s.del} deletes`, s.fail && `${s.fail} wrong passwords`, s.newdev && `${s.newdev} new devices`, s.perm && `${s.perm} permission changes`, s.dl && `${s.dl} downloads`].filter(Boolean);
  if (sx.length) L.push(`🛡 ${sx.join(', ')}`);
  if (r.bugs || r.bugsOpen) L.push(`🐞 Problems: ${r.bugs} reported today, ${r.bugsOpen} open`);
  return L.join('\n');
}
// at 22:00 Kuwait time: make the report and tell the admins (once a day)
export async function toolsTick(env, note, push) {
  const now = Date.now(), h = new Date(now + KW).getUTCHours(); if (h < 22) return;
  const d = kwDay(now), { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'co:%:push:subs'").all();
  for (const row of results || []) {
    const co = row.k.split(':')[1]; if (!/^\w{1,20}$/.test(co)) continue;
    const cfg = P(await kvGet(env, `x:eod:cfg:${co}`), { on: true }); if (cfg.on === false) continue;
    const dk = `x:eod:${co}:${d}`; if (await kvGet(env, dk)) continue;
    const r = await eodOf(env, co, d); await kvPut(env, dk, r);
    await env.DB.prepare('DELETE FROM kv WHERE k LIKE ? AND k < ?').bind(`x:eod:${co}:%`, `x:eod:${co}:${kwDay(now - 60 * DAY)}`).run().catch(() => {});
    if (note) await note(env, co, { t: '🌙 End of day report', b: eodText(r).split('\n').slice(1, 6).join(' · '), k: 'eod', href: 'tools.html?v=eod' });
    if (push) await push(co).catch(() => {});
  }
}

// ---------- API: /api/x/tools ----------
export async function toolsApi(req, env, me, note, push) {
  const co = me.co, url = new URL(req.url), b = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  // 🐞 anyone signed in can report a problem
  if (b.act === 'bug') {
    const txt = S(b.txt, 800).trim(); if (txt.length < 3) return J({ error: 'Write what happened' }, 400);
    const k = `x:bug:${co}`, L = P(await kvGet(env, k), []), x = { id: uid('g'), at: Date.now(), by: S(me.name || me.u, 60), u: S(me.u, 60), txt, page: S(b.page, 120), title: S(b.title, 80), scr: S(b.scr, 20), ua: S(req.headers.get('User-Agent'), 160) };
    L.unshift(x); await kvPut(env, k, L.slice(0, 200));
    if (note) await note(env, co, { t: '🐞 Problem reported', b: `${x.by}: ${txt.slice(0, 120)} · ${x.title || x.page}`, k: 'bug', href: 'tools.html?v=bugs' });
    if (push) await push(co).catch(() => {});
    return J({ ok: true });
  }
  if (!me.admin) return J({ error: 'Admins only' }, 403);
  if (req.method === 'GET') {
    const v = url.searchParams.get('v') || 'bin';
    if (v === 'bin') return J({ list: P(await kvGet(env, `x:bin:idx:${co}`), []) });
    if (v === 'bugs') return J({ list: P(await kvGet(env, `x:bug:${co}`), []) });
    if (v === 'eod') { const d = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('d') || '') ? url.searchParams.get('d') : kwDay(); const saved = P(await kvGet(env, `x:eod:${co}:${d}`), null);
      const r = saved || (await eodOf(env, co, d)); return J({ r, text: eodText(r), saved: !!saved, cfg: P(await kvGet(env, `x:eod:cfg:${co}`), { on: true }) }); }
    return J({ error: 'Unknown' }, 400);
  }
  if (b.act === 'restore') { const e = await binRestore(env, co, S(b.id, 40)); return e ? J({ error: e }, 409) : J({ ok: true }); }
  if (b.act === 'purge') { await binDrop(env, co, S(b.id, 40)); return J({ ok: true }); }
  if (b.act === 'bugdone') { const k = `x:bug:${co}`, L = P(await kvGet(env, k), []), x = L.find((y) => y.id === b.id); if (!x) return J({ error: 'Not found' }, 404); x.done = b.done === false ? undefined : { by: S(me.name || me.u, 60), at: Date.now() }; await kvPut(env, k, L); return J({ ok: true }); }
  if (b.act === 'eodcfg') { await kvPut(env, `x:eod:cfg:${co}`, { on: !!b.on }); return J({ ok: true }); }
  return J({ error: 'Unknown action' }, 400);
}
