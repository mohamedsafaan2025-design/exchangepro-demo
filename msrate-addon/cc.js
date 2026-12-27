// 👥 Customer Care team (add-on): who is on shift now (from the schedule), open/late chats per person,
// moving chats, auto-assign that follows the schedule, and the morning move of chats from people who are off.
// Only chat ownership (ibx_conv.who) is read and changed — never the messages.
//   GET  /api/x/ccteam                     → team, settings
//   POST /api/x/ccteam { act: 'map', u, e }      link a user to a schedule employee
//   POST /api/x/ccteam { act: 'cfg', sched, morning, pool }
//   POST /api/x/ccteam { act: 'move', from, to } to = a user or '*' (the people on shift now)
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const KW = 3 * 3600e3;
const kwDay = (t = Date.now()) => new Date(t + KW).toISOString().slice(0, 10);
const kwMin = (t = Date.now()) => { const d = new Date(t + KW); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const hm = (s) => { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };
const inSpan = (now, s, t) => { const a = hm(s), b = hm(t); if (a == null || b == null) return false; return b > a ? now >= a && now < b : now >= a || now < b; };
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z\u0600-\u06ff]+/g, ' ').trim();

export const canTeam = (me) => !!(me && (me.admin || (me.perms || []).includes('customers.dash')));

async function cfgOf(env, co) { return { sched: false, morning: false, pool: [], ...pj(await kvGet(env, `x:cc:team:${co}`), {}) }; }
async function mapOf(env, co) { return pj(await kvGet(env, `x:cc:map:${co}`), {}); }

// today's shift of every user that is linked to a schedule employee
async function shifts(env, co, M) {
  const d = kwDay(), now = kwMin(), ids = Object.values(M).filter(Boolean); if (!ids.length) return {};
  const { results } = await env.DB.prepare(`SELECT e, s, t, s2, t2, off, n FROM stf_sched WHERE co=? AND d=?`).bind(co, d).all();
  const R = Object.fromEntries((results || []).map((r) => [r.e, r])), out = {};
  for (const [u, e] of Object.entries(M)) { if (!e) continue; const r = R[e];
    if (!r) { out[u] = { st: 'none' }; continue; }
    if (r.off || !r.s) { out[u] = { st: 'off', n: String(r.n || '').slice(0, 30) }; continue; }
    out[u] = { st: inSpan(now, r.s, r.t) || inSpan(now, r.s2, r.t2) ? 'on' : 'later', s: r.s, t: r.t, s2: r.s2 || '', t2: r.t2 || '' }; }
  return out;
}
async function usersOf(env, co) { return pj(await kvGet(env, `co:${co}:users`), []).filter((u) => u && u.u && u.active !== false); }

// spread chats over people, the one with the fewest open chats first
async function spread(env, co, cids, targets, openBy) {
  if (!cids.length || !targets.length) return [];
  const cnt = Object.fromEntries(targets.map((u) => [u, openBy[u] || 0])), now = Date.now(), moved = [];
  for (const cid of cids) { const to = targets.slice().sort((a, b) => cnt[a] - cnt[b])[0]; cnt[to]++; moved.push([cid, to]); }
  const st = env.DB.prepare(`UPDATE ibx_conv SET who=?, ver=? WHERE co=? AND cid=? AND done=0`);
  for (let i = 0; i < moved.length; i += 50) await env.DB.batch(moved.slice(i, i + 50).map(([cid, to], j) => st.bind(to, now + i + j, co, cid)));
  return moved;
}
async function openCounts(env, co) {
  const { results } = await env.DB.prepare(`SELECT who, count(*) n FROM ibx_conv WHERE co=? AND done=0 AND (hid IS NULL OR hid=0) AND cid NOT LIKE '%@g.us' GROUP BY who`).bind(co).all();
  return Object.fromEntries((results || []).map((r) => [r.who || '', r.n]));
}
async function logMove(env, co, by, lines) { const k = `x:cc:moves:${co}`, L = pj(await kvGet(env, k), []); L.unshift({ at: new Date().toISOString(), by, lines }); await kvSet(env, k, L.slice(0, 100)); }

export async function ccTeamApi(req, env, me, url) {
  if (!canTeam(me)) return J({ error: 'No permission' }, 403);
  const co = me.co, who = me.name || me.u;
  if (req.method === 'GET') {
    const [U, M, C] = await Promise.all([usersOf(env, co), mapOf(env, co), cfgOf(env, co)]);
    const SH = await shifts(env, co, M), now = Date.now();
    const ibxCfg = pj(await kvGet(env, `co:${co}:ibx:cfg`), {}), sla = (+ibxCfg.sla || 15) * 60e3;
    const { results: conv } = await env.DB.prepare(`SELECT who, unread, last_at, last_dir FROM ibx_conv WHERE co=? AND done=0 AND (hid IS NULL OR hid=0) AND cid NOT LIKE '%@g.us'`).bind(co).all();
    const { results: pres } = await env.DB.prepare(`SELECT u, max(at) at FROM ibx_pres WHERE co=? GROUP BY u`).bind(co).all().catch(() => ({ results: [] }));
    const P = Object.fromEntries((pres || []).map((r) => [r.u, r.at]));
    const by = {}; for (const c of conv || []) { const k = c.who || ''; const o = (by[k] = by[k] || { open: 0, un: 0, late: 0 }); o.open++; if (c.unread > 0) o.un++; if (c.last_dir === 'in' && now - c.last_at > sla) o.late++; }
    const { results: emps } = await env.DB.prepare(`SELECT id, name, br FROM stf_emp WHERE co=? AND act=1 ORDER BY name`).bind(co).all();
    const E = emps || [], guess = (u) => { const a = norm(u.name || u.u).split(' ')[0]; if (!a || a.length < 3) return ''; const hit = E.filter((e) => norm(e.name).split(' ').includes(a)); return hit.length === 1 ? hit[0].id : ''; };
    const team = U.map((u) => ({ u: u.u, name: u.name || u.u, role: u.role, e: M[u.u] || '', guess: M[u.u] ? '' : guess(u), shift: SH[u.u] || null, online: P[u.u] ? now - P[u.u] < 3 * 60e3 : false, seen: P[u.u] || null, ...(by[u.u] || { open: 0, un: 0, late: 0 }) }));
    const gone = Object.entries(by).filter(([k]) => k && !U.some((u) => u.u === k)).map(([k, o]) => ({ u: k, name: k, gone: true, ...o }));
    return J({ team, gone, free: by[''] || { open: 0, un: 0, late: 0 }, emps: E.map((e) => ({ id: e.id, name: e.name, br: e.br })), cfg: C, auto: ibxCfg.auto || { on: false, who: [] }, sla: sla / 60e3, moves: pj(await kvGet(env, `x:cc:moves:${co}`), []).slice(0, 10), today: kwDay() });
  }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.act === 'map') { const M = await mapOf(env, co), u = String(b.u || '').slice(0, 60); if (!u) return J({ error: 'Pick a user' }, 400); if (b.e) M[u] = String(b.e).slice(0, 40); else delete M[u]; await kvSet(env, `x:cc:map:${co}`, M); return J({ ok: true }); }
  if (b.act === 'cfg') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const C = await cfgOf(env, co), U = await usersOf(env, co);
    if (b.sched != null) C.sched = !!b.sched; if (b.morning != null) C.morning = !!b.morning; if (Array.isArray(b.pool)) C.pool = b.pool.map(String).filter((u) => U.some((x) => x.u === u)).slice(0, 60);
    await kvSet(env, `x:cc:team:${co}`, C); if (C.sched) await ccShiftSync(env, co, true); return J({ ok: true, cfg: C }); }
  if (b.act === 'move') {
    const from = String(b.from == null ? '' : b.from).slice(0, 60), to = String(b.to || '').slice(0, 60), U = await usersOf(env, co);
    const { results } = await env.DB.prepare(`SELECT cid FROM ibx_conv WHERE co=? AND done=0 AND (hid IS NULL OR hid=0) AND cid NOT LIKE '%@g.us' AND ${from ? 'who=?' : "(who IS NULL OR who='')"} ORDER BY last_at DESC LIMIT 500`).bind(...(from ? [co, from] : [co])).all();
    const cids = (results || []).map((r) => r.cid); if (!cids.length) return J({ error: 'No open chats to move' }, 400);
    let targets;
    if (to === '*') { const C = await cfgOf(env, co), SH = await shifts(env, co, await mapOf(env, co)); const pool = (C.pool.length ? C.pool : U.map((u) => u.u)).filter((u) => u !== from); targets = pool.filter((u) => (SH[u] || {}).st === 'on'); if (!targets.length) return J({ error: 'Nobody from the team is on shift now' }, 400); }
    else { if (!U.some((u) => u.u === to) || to === from) return J({ error: 'Pick who takes them' }, 400); targets = [to]; }
    const moved = await spread(env, co, cids, targets, await openCounts(env, co)), n = {}; for (const [, t] of moved) n[t] = (n[t] || 0) + 1;
    const line = `${from || 'Nobody'} → ${Object.entries(n).map(([t, k]) => `${t} ${k}`).join(', ')}`; await logMove(env, co, who, [line]);
    return J({ ok: true, moved: moved.length, line });
  }
  return J({ error: 'Unknown action' }, 400);
}

// ⏱ auto-assign follows the schedule: the system's auto-assign list = the team pool ∩ the people on shift now
// (the whole pool when nobody is on shift, so chats never stop being assigned)
export async function ccShiftSync(env, co, force) {
  const C = await cfgOf(env, co); if (!C.sched) return;
  const k = `co:${co}:ibx:cfg`, cfg = pj(await kvGet(env, k), null); if (!cfg || !cfg.auto || !cfg.auto.on) return;
  const U = (await usersOf(env, co)).map((u) => u.u), pool = (C.pool.length ? C.pool : U).filter((u) => U.includes(u));
  const SH = await shifts(env, co, await mapOf(env, co)), on = pool.filter((u) => (SH[u] || {}).st === 'on' || !(SH[u]));   // a user not linked to the schedule stays in
  const ST = pj(await kvGet(env, `x:cc:st:${co}`), {}), away = (u) => ST[u] && ST[u].s && ST[u].s !== 'on';
  const on2 = on.filter((u) => !away(u)), want = (on2.length ? on2 : on.length ? on : pool).slice().sort();
  if (!force && JSON.stringify((cfg.auto.who || []).slice().sort()) === JSON.stringify(want)) return;
  cfg.auto.who = want; await kvSet(env, k, cfg);
}
export async function ccTick(env) {
  const last = +(await kvGet(env, 'x:cc:tick')) || 0; if (Date.now() - last < 5 * 60e3) return; await kvSet(env, 'x:cc:tick', String(Date.now()));
  const { results } = await env.DB.prepare(`SELECT k FROM kv WHERE k LIKE 'x:cc:team:%'`).all();
  for (const r of results || []) { const co = r.k.split(':').pop(); try { await ccShiftSync(env, co); } catch (e) {} }
}
// ☀️ in the morning summary: open chats of people who are off today (or no longer users) go to the people on shift
export async function ccMorning(env, co) {
  const C = await cfgOf(env, co); if (!C.morning) return [];
  const k = `x:cc:am:${co}`, d = kwDay(); if ((await kvGet(env, k)) === d) return []; await kvSet(env, k, d);
  const U = await usersOf(env, co), M = await mapOf(env, co), SH = await shifts(env, co, M), uu = U.map((u) => u.u);
  const pool = (C.pool.length ? C.pool : uu).filter((u) => uu.includes(u)), targets = pool.filter((u) => ['on', 'later'].includes((SH[u] || {}).st));
  if (!targets.length) return ['👥 Customer Care: nobody from the team is on the schedule today — no chats were moved'];
  const away = [...uu.filter((u) => (SH[u] || {}).st === 'off'), ...Object.keys(await openCounts(env, co)).filter((u) => u && !uu.includes(u))];
  const lines = []; let openBy = await openCounts(env, co);
  for (const from of away) {
    const { results } = await env.DB.prepare(`SELECT cid FROM ibx_conv WHERE co=? AND who=? AND done=0 AND (hid IS NULL OR hid=0) AND cid NOT LIKE '%@g.us' LIMIT 500`).bind(co, from).all();
    const cids = (results || []).map((r) => r.cid); if (!cids.length) continue;
    const moved = await spread(env, co, cids, targets.filter((u) => u !== from), openBy), n = {}; for (const [, t] of moved) { n[t] = (n[t] || 0) + 1; openBy[t] = (openBy[t] || 0) + 1; }
    if (moved.length) lines.push(`${from} (${uu.includes(from) ? 'off today' : 'not a user'}) → ${Object.entries(n).map(([t, x]) => `${t} ${x}`).join(', ')}`);
  }
  if (!lines.length) return [];
  await logMove(env, co, 'Morning', lines);
  return ['👥 Chats moved from people who are away: ' + lines.join(' · ')];
}
// 📞 for the calls page: users on shift right now (only those linked to the schedule), and all active users
export async function onShiftUsers(env, co) {
  const U = await usersOf(env, co), SH = await shifts(env, co, await mapOf(env, co)), C = await cfgOf(env, co);
  const pool = (C.pool.length ? C.pool : U.map((u) => u.u)).filter((u) => U.some((x) => x.u === u));
  return { on: pool.filter((u) => (SH[u] || {}).st === 'on'), users: U.map((u) => ({ u: u.u, name: u.name || u.u })) };
}
// 🔄 for the shift handover: today's shift of each user linked to the schedule
export async function shiftsToday(env, co) { return { sh: await shifts(env, co, await mapOf(env, co)), users: (await usersOf(env, co)).map((u) => ({ u: u.u, name: u.name || u.u })) }; }
