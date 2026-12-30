// 🌐 Site-wide add-ons (asked 23 Dec), all read-only on the base system's data:
//   📈 rate history per currency + the weekly competitors report   GET /api/x/rates?v=hist|week
//   💬 customer care performance                                   GET /api/x/cc
//   🩺 system health (page + a phone alert when a part stops)      GET /api/x/health   · healthTick() on the minute timer
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, v).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const KW = 3 * 3600e3, HOUR = 3600e3, DAY = 86400e3;
const kwDay = (t = Date.now()) => new Date(t + KW).toISOString().slice(0, 10);
const kwStart = (d) => Date.parse(d + 'T00:00:00+03:00');
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(Date.parse(d));
const US = 'KIECO', COMPS = ['MULLA', 'MUZAINI', 'KBE', 'NADA', 'AMAN'];

// ---------- 📈 rates ----------
// co:<co>:hist = { d: { INR: { KIECO: [[minute, rate], …], NADA: […] } } } — every change, rate = foreign currency for 1 KWD
function clean(pts) {
  const a = (Array.isArray(pts) ? pts : []).filter((p) => Array.isArray(p) && p[0] > 0 && p[1] > 0).map((p) => [p[0] * 60e3, +p[1]]).sort((x, y) => x[0] - y[0]);
  if (!a.length) return a;
  const v = a.map((p) => p[1]).sort((x, y) => x - y), med = v[v.length >> 1];
  const out = [];
  for (const p of a) { if (p[1] < med * 0.7 || p[1] > med * 1.4) continue; if (out.length && out[out.length - 1][1] === p[1]) continue; out.push(p); }   // typos (a "1") and repeats out
  return out;
}
const at = (s, t) => { let v = null; for (const p of s) { if (p[0] > t) break; v = p[1]; } return v; };
async function histOf(env, co) { const h = pj(await kvGet(env, `co:${co}:hist`), {}); return (h && h.d) || {}; }

// how a currency went between a and b: time each competitor gave the customer more than us, changes, who we followed
function stats(ser, a, b) {
  const ids = Object.keys(ser), us = ser[US] || [];
  const times = new Set([a]);
  for (const id of ids) for (const p of ser[id]) if (p[0] > a && p[0] < b) times.add(p[0]);
  const ts = [...times].sort((x, y) => x - y); ts.push(b);
  const C = {}; for (const id of ids) if (id !== US) C[id] = { above: 0, same: 0, below: 0, both: 0, diff: 0, ch: 0, led: 0 };
  let best = 0, any = 0;
  for (let i = 0; i < ts.length - 1; i++) {
    const t = ts[i], dur = ts[i + 1] - t; if (dur <= 0) continue;
    const o = at(us, t); let top = -Infinity, n = 0;
    for (const id of Object.keys(C)) {
      const v = at(ser[id], t); if (v == null) continue; n++; if (v > top) top = v;
      if (o == null) continue;
      const c = C[id], eps = o * 1e-6; c.both += dur; c.diff += (v - o) * dur;
      if (v > o + eps) c.above += dur; else if (v < o - eps) c.below += dur; else c.same += dur;
    }
    if (o != null && n) { any += dur; if (o >= top - o * 1e-6) best += dur; }
  }
  const ourCh = us.filter((p) => p[0] > a && p[0] <= b);
  for (const id of Object.keys(C)) C[id].ch = ser[id].filter((p) => p[0] > a && p[0] <= b).length;
  // who moved before us: for each change of ours, the last competitor change in the 3 hours before it
  let first = 0;
  for (const p of ourCh) {
    let lead = null, lt = 0;
    for (const id of Object.keys(C)) for (const q of ser[id]) if (q[0] < p[0] && q[0] >= p[0] - 3 * HOUR && q[0] > lt) { lt = q[0]; lead = id; }
    if (lead) C[lead].led++; else first++;
  }
  const hours = Array(24).fill(0);
  for (const id of Object.keys(C)) for (const q of ser[id]) if (q[0] > a && q[0] <= b) hours[new Date(q[0] + KW).getUTCHours()]++;
  const comps = {};
  for (const [id, c] of Object.entries(C)) comps[id] = { ch: c.ch, led: c.led, above: c.both ? c.above / c.both : null, same: c.both ? c.same / c.both : null, avg: c.both ? c.diff / c.both : null, cover: (b - a) ? c.both / (b - a) : 0 };
  return { best: any ? best / any : null, ourCh: ourCh.length, first, comps, hours };
}

function lastWeekStart(now = Date.now()) {       // the last full Sunday–Saturday week, Kuwait time
  const d = new Date(kwStart(kwDay(now)) + KW), wd = d.getUTCDay();
  return kwDay(kwStart(kwDay(now)) - (wd + 7) * DAY + 12 * HOUR);
}

export async function ratesApi(req, env, me, url) {
  if (!(me.admin || (me.pages || []).includes('competitors'))) return J({ error: 'No permission' }, 403);
  const h = await histOf(env, me.co), curs = Object.keys(h);
  const v = url.searchParams.get('v') || 'hist', now = Date.now();
  if (v === 'week') {
    let s = url.searchParams.get('start'); if (!isDay(s)) s = lastWeekStart(now);
    const a = kwStart(s), b = Math.min(a + 7 * DAY, now);
    const rows = [], act = {}; let ourCh = 0;
    for (const cur of curs) {
      const ser = {}; for (const [id, pts] of Object.entries(h[cur] || {})) ser[id] = clean(pts);
      if (!ser[US] || !ser[US].length) continue;
      const st = stats(ser, a, b); ourCh += st.ourCh;
      let top = null; for (const [id, c] of Object.entries(st.comps)) { act[id] = (act[id] || 0) + c.ch; if (c.above != null && c.above > 0.001 && (!top || c.above > top.pct)) top = { id, pct: c.above, avg: c.avg }; }
      const gaps = Object.values(st.comps).filter((c) => c.avg != null).map((c) => c.avg);
      rows.push({ cur, best: st.best, top, ourCh: st.ourCh, first: st.first, gap: gaps.length ? Math.max(...gaps) : null, comps: st.comps });
    }
    const active = Object.entries(act).sort((x, y) => y[1] - x[1])[0] || null;
    return J({ start: s, end: kwDay(a + 6 * DAY + 12 * HOUR), partial: b < a + 7 * DAY, rows, ourCh, active: active ? { id: active[0], n: active[1] } : null, prev: kwDay(a - 7 * DAY + 12 * HOUR), next: a + 7 * DAY <= now ? kwDay(a + 7 * DAY + 12 * HOUR) : null });
  }
  let cur = String(url.searchParams.get('cur') || '').toUpperCase(); if (!h[cur]) cur = h.INR ? 'INR' : curs[0];
  const days = Math.min(60, Math.max(1, +url.searchParams.get('days') || 30)), a = now - days * DAY;
  const ser = {}, out = {};
  for (const [id, pts] of Object.entries((cur && h[cur]) || {})) {
    const s = clean(pts); ser[id] = s;
    const i = s.findIndex((p) => p[0] > a), keep = i < 0 ? s.slice(-1) : s.slice(Math.max(0, i - 1));
    out[id] = keep.map((p) => [Math.round(p[0] / 60e3), p[1]]);
  }
  const first = Math.min(...Object.values(ser).map((s) => (s[0] ? s[0][0] : now)));
  return J({ cur, curs, days, from: Math.max(a, first), to: now, series: out, stats: cur ? stats(ser, Math.max(a, first), now) : null });
}

// ---------- 💬 customer care ----------
// a "wait" starts with the customer's first message after our last answer and ends at our next answer (by = who answered)
export async function ccApi(req, env, me, url) {
  if (!(me.admin || (me.perms || []).includes('customers.dash'))) return J({ error: 'No permission' }, 403);
  const today = kwDay();
  let from = url.searchParams.get('from'), to = url.searchParams.get('to');
  if (!isDay(to) || to > today) to = today;
  if (!isDay(from) || from > to) from = kwDay(kwStart(to) - 6 * DAY + 12 * HOUR);
  if (kwStart(to) - kwStart(from) > 92 * DAY) from = kwDay(kwStart(to) - 92 * DAY + 12 * HOUR);
  const a = kwStart(from), b = kwStart(to) + DAY, now = Date.now();
  const { results: msgs } = await env.DB.prepare(`SELECT cid, dir, at, by FROM ibx_msg WHERE co=? AND at>=? AND at<? AND dir IN ('in','out') AND cid NOT LIKE '%@g.us' ORDER BY cid, at`).bind(me.co, a, b).all();
  const days = {}, staff = {}, heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (let t = a; t < b; t += DAY) days[kwDay(t + HOUR)] = { chats: new Set(), inN: 0, outN: 0 };
  const waits = []; let open = null, cid = null, openN = 0;
  const W = (s) => { const h = new Date(s + KW).getUTCHours(); return h >= 8 && h < 23; };   // timed only when the wait began in working hours
  const flush = () => { if (open && now - open > 15 * 60e3) openN++; open = null; };
  for (const m of msgs) {
    if (m.cid !== cid) { flush(); cid = m.cid; }
    const d = kwDay(m.at), dy = days[d];
    if (m.dir === 'in') {
      if (dy) { dy.inN++; dy.chats.add(m.cid); }
      const k = new Date(m.at + KW); heat[k.getUTCDay()][k.getUTCHours()]++;
      if (open == null) open = m.at;
    } else {
      if (dy) dy.outN++;
      const by = String(m.by || '').trim() || '—', s = staff[by] || (staff[by] = { by, sent: 0, replies: 0, w: [] });
      s.sent++;
      if (open != null) { s.replies++; if (W(open)) { const w = (m.at - open) / 60e3; s.w.push(w); waits.push(w); } open = null; }
    }
  }
  flush();
  const med = (x) => { if (!x.length) return null; const s = [...x].sort((p, q) => p - q), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
  const share = (x, lim) => (x.length ? x.filter((w) => w <= lim).length / x.length : null);
  const st = Object.values(staff).map((s) => ({ by: s.by, sent: s.sent, replies: s.replies, med: med(s.w), fast: share(s.w, 5), hour: share(s.w, 60), timed: s.w.length })).sort((x, y) => y.replies - x.replies || y.sent - x.sent);
  const dl = Object.entries(days).map(([d, x]) => ({ d, chats: x.chats.size, inN: x.inN, outN: x.outN }));
  const all = new Set(); for (const m of msgs) if (m.dir === 'in') all.add(m.cid);
  // waiting for an answer right now (customers only, not snoozed, not done)
  const { results: wait } = await env.DB.prepare(`SELECT cid, ch, COALESCE(NULLIF(name,''), NULLIF(wname,''), phone, cid) nm, last_at, unread, who FROM ibx_conv WHERE co=? AND last_dir='in' AND COALESCE(done,0)=0 AND COALESCE(hid,0)=0 AND COALESCE(snz,0)<? AND cid NOT LIKE '%@g.us' AND last_at>? ORDER BY last_at LIMIT 60`).bind(me.co, now, now - 7 * DAY).all();
  return J({ from, to, today, days: dl, staff: st, heat, sum: { chats: all.size, inN: dl.reduce((s, x) => s + x.inN, 0), outN: dl.reduce((s, x) => s + x.outN, 0), replies: st.reduce((s, x) => s + x.replies, 0), med: med(waits), fast: share(waits, 5), hour: share(waits, 60), unanswered: openN },
    waiting: wait.map((w) => ({ cid: w.cid, ch: w.ch, nm: String(w.nm || '').slice(0, 60), min: Math.round((now - w.last_at) / 60e3), unread: w.unread || 0, who: w.who || '' })) });
}

// ---------- 🩺 system health ----------
const ago = (t) => (t ? Date.now() - t : Infinity);
async function checks(env, co) {
  const now = Date.now(), hk = new Date(now + KW).getUTCHours(), day = hk >= 7 && hk < 23;
  const [tick, srv, rl, bot, queue, meta, subs, bk, desk, lastIn, lastOut, errs, socJ, socC, remY, remT] = await Promise.all([
    kvGet(env, 'tick:last'), kvGet(env, 'srv'), kvGet(env, `co:${co}:ratelist`), kvGet(env, `co:${co}:wa:bot`), kvGet(env, `co:${co}:wa:queue`),
    env.DB.prepare(`SELECT v FROM ibx_state WHERE co=? AND k='meta'`).bind(co).first().then((r) => r && r.v).catch(() => null),
    kvGet(env, `co:${co}:push:subs`), kvGet(env, `co:${co}:bk:last`), kvGet(env, `x:desk:am:${co}`),
    env.DB.prepare(`SELECT MAX(at) t FROM ibx_msg WHERE co=? AND dir='in' AND cid NOT LIKE '%@g.us'`).bind(co).first().then((r) => r && r.t).catch(() => null),
    env.DB.prepare(`SELECT MAX(at) t FROM ibx_msg WHERE co=? AND dir='out'`).bind(co).first().then((r) => r && r.t).catch(() => null),
    env.DB.prepare(`SELECT at, w, n FROM errlog WHERE co=? OR co IS NULL OR co='' ORDER BY id DESC LIMIT 8`).bind(co).all().then((r) => r.results).catch(() => []),
    kvGet(env, `x:soc:jobs:${co}`), kvGet(env, `x:soc:cfg:${co}`), kvGet(env, `x:rem:${co}:${kwDay(now - DAY)}`), kvGet(env, `x:rem:${co}:${kwDay(now)}`),
  ]);
  const out = [];
  const t = +tick || 0;
  out.push({ id: 'timer', st: ago(t) < 3 * 60e3 ? 'ok' : ago(t) < 15 * 60e3 ? 'warn' : 'bad', at: t || null, val: t ? Math.round(ago(t) / 60e3) : null });
  const s = pj(srv, {}), sAt = +s.at || 0, okL = Array.isArray(s.ok) ? s.ok : [], why = s.why && typeof s.why === 'object' ? s.why : {};
  const comps = COMPS.map((id) => ({ id, ok: okL.includes(id), why: okL.includes(id) ? '' : String(why[id] || 'not read').slice(0, 120) }));
  const down = comps.filter((c) => !c.ok).length;
  const stale = day && ago(sAt) > 90 * 60e3;   // the system reads them about every half hour
  out.push({ id: 'comps', st: stale || down >= 2 ? 'bad' : down || (day && ago(sAt) > 45 * 60e3) ? 'warn' : 'ok', at: sAt || null, comps, stale, alert: true });
  const r = pj(rl, {}), rAt = Date.parse(r.at || '') || 0;
  out.push({ id: 'ratelist', st: ago(rAt) > 30 * HOUR ? 'warn' : 'ok', at: rAt || null, by: r.by || '' });
  const w = pj(bot, {}), q = pj(queue, []);
  const qa = Array.isArray(q) ? q.map((x) => Date.parse((x && x.at) || '') || 0).filter(Boolean) : [];
  out.push({ id: 'wa', st: w.state === 'ready' ? 'ok' : 'bad', state: String(w.state || 'unknown').slice(0, 30), at: Date.parse(w.at || '') || null, queue: Array.isArray(q) ? q.length : 0, qOld: qa.length ? Math.min(...qa) : null, alert: true });
  out.push({ id: 'chats', st: day && ago(lastIn) > 12 * HOUR ? 'warn' : 'ok', at: lastIn || null, out: lastOut || null });
  const m = pj(meta, {}), mErr = m.err && typeof m.err === 'object' ? Object.keys(m.err).length : 0;
  out.push({ id: 'meta', st: !m.at ? 'warn' : mErr ? 'bad' : ago(m.at) > 60 * 60e3 ? 'warn' : 'ok', at: m.at || null, page: String(m.page || '').slice(0, 60), ig: String(m.ig || '').slice(0, 40), err: mErr, alert: true });
  const sb = pj(subs, []), dk = pj(desk, {});
  out.push({ id: 'push', st: Array.isArray(sb) && sb.length ? 'ok' : 'warn', n: Array.isArray(sb) ? sb.length : 0, morning: dk.d === kwDay(now) ? dk.at : null });
  const yest = kwDay(now - DAY);
  out.push({ id: 'backup', st: bk === kwDay(now) || (bk === yest && hk < 10) ? 'ok' : 'bad', day: bk || null });
  const e24 = (errs || []).filter((e) => ago(Date.parse(e.at)) < DAY), e1 = (errs || []).filter((e) => ago(Date.parse(e.at)) < HOUR).reduce((x, e) => x + (+e.n || 1), 0);
  out.push({ id: 'errors', st: e1 >= 20 ? 'bad' : e24.length ? 'warn' : 'ok', n24: e24.reduce((x, e) => x + (+e.n || 1), 0), last: (errs || []).slice(0, 5).map((e) => ({ at: e.at, w: String(e.w || '').slice(0, 140), n: +e.n || 1 })), alert: true });
  // 📣 Social: posts that failed in the last 24 h, posts waiting for approval, open or closed
  const sj = pj(socJ, []), sc = pj(socC, {}), sF = sj.filter((j) => ['err', 'part'].includes(j.st) && ago(j.at) < DAY).length, sW = sj.filter((j) => j.st === 'review').length, sS = sj.filter((j) => j.st === 'sched').length;
  const sLast = sj.reduce((a, j) => Math.max(a, ['ok', 'part'].includes(j.st) ? (j.when || j.at) : 0), 0);
  out.push({ id: 'social', st: sF ? 'bad' : sc.on === false && sS ? 'warn' : sW ? 'warn' : 'ok', fail: sF, wait: sW, sched: sS, closed: sc.on === false, at: sLast || null });
  // 💵 Finance: yesterday's branch report entered (checked after 11:00)
  out.push({ id: 'remit', st: remY || remT ? 'ok' : hk >= 11 ? 'warn' : 'ok', yest: !!remY, today: !!remT, d: kwDay(now - DAY) });
  return out;
}

export async function healthApi(req, env, me) {
  if (req.method === 'POST') {
    if (!me.admin) return J({ error: 'Admins only' }, 403);
    const b = await req.json().catch(() => ({}));
    if (b.act === 'clearq') {   // 🧹 messages waiting more than a day: they would go out late, so the admin can drop them
      const q = pj(await kvGet(env, `co:${me.co}:wa:queue`), []), keep = (Array.isArray(q) ? q : []).filter((x) => ago(Date.parse((x && x.at) || '') || 0) < DAY);
      await kvSet(env, `co:${me.co}:wa:queue`, JSON.stringify(keep)); return J({ ok: true, removed: (Array.isArray(q) ? q.length : 0) - keep.length });
    }
    if (b.act === 'mute') {   // 🔕 no phone alert for one part for some hours
      const id = String(b.id || '').slice(0, 20), h = Math.min(72, Math.max(0, +b.h || 0)), k = `x:health:${me.co}`, st = pj(await kvGet(env, k), {});
      st.mute = st.mute || {}; if (h) st.mute[id] = Date.now() + h * HOUR; else delete st.mute[id]; await kvSet(env, k, JSON.stringify(st)); return J({ ok: true, mute: st.mute });
    }
    if (b.act === 'now') { await healthCo(env, me.co, null, Date.now(), true); }   // 🔄 check now (and record it), no alert from here
    else return J({ error: 'Unknown action' }, 400);
  }
  if (!me.admin) return J({ error: 'Admins only' }, 403);
  const [list, al] = await Promise.all([checks(env, me.co), kvGet(env, `x:health:${me.co}`)]);
  const a = pj(al, {});
  const [hist, inc, spd, size] = await Promise.all([`hist`, `inc`, `spd`, `size`].map(async (s) => pj(await kvGet(env, `x:health:${s}:${me.co}`), s === 'inc' || s === 'spd' ? [] : {})));
  const sp = spd.slice(-3), avg = sp.length ? Math.round(sp.reduce((x, r) => x + r[1], 0) / sp.length) : null;
  list.push({ id: 'speed', st: avg == null ? 'ok' : avg > 1500 ? 'bad' : avg > 600 ? 'warn' : 'ok', db: avg, at: sp.length ? sp[sp.length - 1][0] : null });
  return J({ at: Date.now(), checks: list, since: a.since || {}, sent: a.last || null, mute: Object.fromEntries(Object.entries(a.mute || {}).filter(([, u]) => u > Date.now())), hist, inc: inc.slice(-200).reverse(), spd, size });
}

// on the minute timer (at most every 5 minutes): a part that has been down 15 minutes sends the admins one phone alert
// (WhatsApp and backups are left out: the system already alerts those itself)
export async function healthTick(env, push) {
  const now = Date.now(), last = +(await kvGet(env, 'x:health:tick')) || 0;
  if (now - last < 5 * 60e3) return;
  await kvSet(env, 'x:health:tick', String(now));
  const { results } = await env.DB.prepare(`SELECT k FROM kv WHERE k LIKE 'co:%:push:subs'`).all();
  for (const row of results || []) { const co = row.k.split(':')[1]; if (/^\w{1,20}$/.test(co)) await healthCo(env, co, push, now, false); }
}
// one company's check: history, incidents, speed, data size, alerts
async function healthCo(env, co, push, now, manual) {
  {
    const t0 = Date.now(); await env.DB.prepare('SELECT 1').first(); const dbMs = Date.now() - t0;
    const t1 = Date.now(), list = await checks(env, co), chkMs = Date.now() - t1, st = pj(await kvGet(env, `x:health:${co}`), {});
    // ⚡ speed: 24 hours of samples [time, database ms, all checks ms]
    { const k = `x:health:spd:${co}`, S = pj(await kvGet(env, k), []).filter((r) => now - r[0] < DAY); S.push([now, dbMs, chkMs]); await kvSet(env, k, JSON.stringify(S.slice(-400))); }
    // 🗄 data size, once a day
    { const k = `x:health:size:${co}`, Z = pj(await kvGet(env, k), {}), d = kwDay(now);
      if (!Z.days || !Z.days[d]) { try { const r = await env.DB.prepare('SELECT k, length(v) l FROM kv').all(), G = {};
          for (const x of r.results || []) { const s = String(x.k).split(':'), g = s[0] === 'co' ? 'co:' + (s[2] || '') : s[0] === 'x' ? 'x:' + (s[1] || '') : s[0]; G[g] = (G[g] || 0) + (+x.l || 0); }
          const tb = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").all(), T = {};
          for (const x of (tb.results || []).slice(0, 60)) { if (!/^\w+$/.test(x.name)) continue; try { T[x.name] = (await env.DB.prepare(`SELECT count(*) n FROM "${x.name}"`).first()).n; } catch (e) {} }
          const m = await env.DB.prepare('SELECT 1').run(), size = (m.meta && (m.meta.size_after || m.meta.db_size)) || 0;
          Z.days = Z.days || {}; Z.days[d] = size; for (const k2 of Object.keys(Z.days)) if (k2 < kwDay(now - 60 * DAY)) delete Z.days[k2];
          Z.groups = Object.entries(G).sort((a, b) => b[1] - a[1]).slice(0, 12); Z.kv = Object.values(G).reduce((a, b) => a + b, 0); Z.tables = Object.entries(T).sort((a, b) => b[1] - a[1]).slice(0, 12); Z.at = now;
          await kvSet(env, k, JSON.stringify(Z)); } catch (e) {} } }
    // 📈 7 days of history: for each part, how many checks were ok / to check / stopped each day
    if (!manual) { const hk = `x:health:hist:${co}`, H = pj(await kvGet(env, hk), {}), d = kwDay(now); for (const c of list) { const x = ((H[c.id] = H[c.id] || {})[d] = H[c.id][d] || [0, 0, 0]); x[{ ok: 0, warn: 1, bad: 2 }[c.st] ?? 1]++;
        for (const k of Object.keys(H[c.id])) if (k < kwDay(now - 31 * DAY)) delete H[c.id][k]; } await kvSet(env, hk, JSON.stringify(H)); }
    st.since = st.since || {}; st.sent = st.sent || {};
    const bad = [];
    const ik = `x:health:inc:${co}`, I = pj(await kvGet(env, ik), []); let ich = false;   // 📋 incidents: when a part stopped and when it came back
    for (const c of list) {
      const open = I.findLast ? I.findLast((x) => x.p === c.id && !x.to) : [...I].reverse().find((x) => x.p === c.id && !x.to);
      if (c.st === 'bad' && !open) { I.push({ p: c.id, from: now }); ich = true; } else if (c.st !== 'bad' && open) { open.to = now; ich = true; }
    }
    if (ich) await kvSet(env, ik, JSON.stringify(I.filter((x) => !x.to || now - x.to < 30 * DAY).slice(-300)));
    st.mute = Object.fromEntries(Object.entries(st.mute || {}).filter(([, u]) => u > now));
    for (const c of list) {
      if (c.st === 'bad') { if (!st.since[c.id]) st.since[c.id] = now; } else delete st.since[c.id];
      if (!manual && !st.mute[c.id] && c.alert && c.st === 'bad' && now - st.since[c.id] >= 15 * 60e3 && now - (st.sent[c.id] || 0) >= 6 * HOUR) bad.push(c);
    }
    if (bad.length) {
      const name = { wa: '📵 WhatsApp is not connected — Customer Care and the group posts are not working. Open the WhatsApp bot on the computer', comps: '📊 Competitor rates are not being read', meta: '💬 Facebook / Instagram messages have a problem', errors: '⚠️ Many errors in the last hour' };
      const lines = bad.map((c) => c.id === 'comps' && c.stale ? `📊 Competitor rates not read for ${Math.round(ago(c.at) / 60e3)} min` : name[c.id] + (c.id === 'comps' ? ': ' + c.comps.filter((x) => !x.ok).map((x) => x.id).join(', ') : ''));
      for (const c of bad) st.sent[c.id] = now;
      st.last = { id: 'h' + now, at: new Date(now).toISOString(), t: '🩺 System health', b: lines.join('\n') };
      await kvSet(env, `x:health:${co}`, JSON.stringify(st));
      if (push) await push(co).catch(() => {});
    } else await kvSet(env, `x:health:${co}`, JSON.stringify(st));
  }
}
// the latest alert, for the phone's notification (read by /api/changes)
export async function healthAlert(env, co) { const st = pj(await kvGet(env, `x:health:${co}`), {}); return st.last && Date.now() - Date.parse(st.last.at) < 6 * HOUR ? st.last : null; }
