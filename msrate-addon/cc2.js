// 🗂 Customer Care desk (add-on): complaints with an owner and a due time, weekly quality reviews of chats, the result
// of each closed chat (transfer / rate only / complaint / no answer), customer rate alerts, the shift handover, daily
// targets per person, and a search for any customer. Message text is never read here.
import { cfgOf as callsCfg, after } from './calls.js';
import { shiftsToday, ccShiftSync } from './cc.js';
import { CUR_WORDS } from './ccx.js';
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const KW = 3 * 3600e3, H = 3600e3, DAY = 864e5;
const kwDay = (t = Date.now()) => new Date(t + KW).toISOString().slice(0, 10);
const kwStart = (d) => Date.parse(d + 'T00:00:00+03:00');
const kwMin = (t = Date.now()) => { const d = new Date(t + KW); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const hm = (s) => { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };
const tail8 = (n) => String(n || '').replace(/\D/g, '').slice(-8);
const rid = (n = 10) => { const a = new Uint8Array(n); crypto.getRandomValues(a); const c = 'abcdefghijkmnopqrstuvwxyz23456789'; return [...a].map((x) => c[x % c.length]).join(''); };
const PH8 = "substr(replace(replace(replace(phone,'+',''),' ',''),'-',''),-8)";
export const canDesk = (me) => !!(me && (me.admin || (me.perms || []).includes('customers.dash') || (me.pages || []).includes('customers')));
const isMgr = (me) => !!(me && (me.admin || (me.perms || []).includes('customers.dash')));
export const CASE_RSN = ['delay', 'wrong', 'rate', 'service', 'refund', 'other'];
export const OUTS = ['transfer', 'rate', 'complaint', 'noreply', 'other'];
const QA_N = 4;

let ready = false;
async function ensure(env) {
  if (ready) return;
  for (const s of [
    `CREATE TABLE IF NOT EXISTS cc_case (co TEXT NOT NULL, id TEXT NOT NULL, at INTEGER, src TEXT, cid TEXT, t8 TEXT, num TEXT, name TEXT, rsn TEXT, txt TEXT, own TEXT, st TEXT, due INTEGER, done_at INTEGER, by_ TEXT, esc INTEGER, log TEXT, PRIMARY KEY (co, id))`,
    `CREATE TABLE IF NOT EXISTS cc_qa (co TEXT NOT NULL, id TEXT NOT NULL, at INTEGER, cid TEXT, staff TEXT, rev TEXT, s1 INTEGER, s2 INTEGER, s3 INTEGER, s4 INTEGER, note TEXT, PRIMARY KEY (co, id))`,
    `CREATE TABLE IF NOT EXISTS cc_out (co TEXT NOT NULL, cid TEXT NOT NULL, at INTEGER NOT NULL, res TEXT, cur TEXT, by_ TEXT, t8 TEXT, PRIMARY KEY (co, cid, at))`,
    `CREATE TABLE IF NOT EXISTS cc_ral (co TEXT NOT NULL, id TEXT NOT NULL, at INTEGER, cid TEXT, t8 TEXT, num TEXT, name TEXT, cur TEXT, target REAL, st TEXT, hit_at INTEGER, hit_rate REAL, sent_at INTEGER, by_ TEXT, PRIMARY KEY (co, id))`,
    `CREATE TABLE IF NOT EXISTS cc_trq (co TEXT NOT NULL, id TEXT NOT NULL, at INTEGER, cid TEXT, t8 TEXT, num TEXT, name TEXT, cur TEXT, amt REAL, kwd REAL, br TEXT, note TEXT, st TEXT, by_ TEXT, done_by TEXT, done_at INTEGER, PRIMARY KEY (co, id))`,
    `CREATE INDEX IF NOT EXISTS cc_out_at ON cc_out (co, at)`, `CREATE INDEX IF NOT EXISTS cc_case_st ON cc_case (co, st)`]) await env.DB.prepare(s).run();
  ready = true;
}
const DCFG = { reopen: false, prio: false, prioWho: '', prioSla: 5, eod: true, csatCase: true };
const dcfgOf = async (env, co) => ({ ...DCFG, ...pj(await kvGet(env, `x:cc:dcfg:${co}`), {}) });
const kbOf = async (env, co) => pj(await kvGet(env, `x:cc:kb:${co}`), []);
const goalsOf = async (env, co) => ({ med: 5, late: 0, replies: 1, sla: 15, ...pj(await kvGet(env, `x:cc:goal:${co}`), {}) });
async function usersOf(env, co) { return pj(await kvGet(env, `co:${co}:users`), []).filter((u) => u && u.u && u.active !== false).map((u) => ({ u: u.u, name: u.name || u.u })); }
// today's retail rates: units of each currency for 1 KWD
export async function retailRates(env, co) {
  const v = pj(await kvGet(env, `co:${co}:posts:rates`), {}), R = {};
  for (const r of v.list || []) { const p = parseFloat(r.perKwd), k = parseFloat(r.per1000), x = p > 0 ? p : k > 0 ? 1000 / k : 0; if (r.cur && x > 0) R[String(r.cur).toUpperCase()] = +x.toFixed(4); }
  return R;
}
// answers per person per day, and the wait before each answer (the wait counts only when it began in working hours)
async function staffDays(env, co, from, to, cfg) {
  const { results } = await env.DB.prepare(`SELECT cid, dir, at, by FROM ibx_msg WHERE co=? AND at>=? AND at<? AND dir IN ('in','out') AND cid NOT LIKE '%@g.us' ORDER BY cid, at`).bind(co, from - 2 * H, to).all();
  const out = {}; let cid = null, open = null;
  for (const m of results || []) {
    if (m.cid !== cid) { cid = m.cid; open = null; }
    if (m.dir === 'in') { if (open == null) open = m.at; continue; }
    const by = String(m.by || '').trim(); if (!by || by.startsWith('🤖') || by === '📱 Phone') { open = null; continue; }
    if (open != null && m.at >= from) { const d = kwDay(m.at), o = ((out[d] = out[d] || {})[by] = out[d][by] || { r: 0, w: [] }); o.r++; if (!after(open, cfg)) o.w.push((m.at - open) / 60e3); }
    open = null;
  }
  return out;
}
const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

export async function cc2Api(req, env, me, url) {
  if (!canDesk(me)) return J({ error: 'No permission' }, 403);
  await ensure(env);
  const co = me.co, who = me.name || me.u, now = Date.now(), v = url.searchParams.get('v') || '';
  if (req.method === 'GET') {
    if (v === 'cases') {
      const { results } = await env.DB.prepare(`SELECT * FROM cc_case WHERE co=? AND (st<>'done' OR at>?) ORDER BY CASE st WHEN 'done' THEN 1 ELSE 0 END, due LIMIT 500`).bind(co, now - 60 * DAY).all();
      return J({ cases: (results || []).map((c) => ({ ...c, by: c.by_, by_: undefined, log: pj(c.log, []) })), users: await usersOf(env, co), rsn: CASE_RSN, mgr: isMgr(me), me: me.u });
    }
    if (v === 'qa') {
      if (!isMgr(me)) return J({ error: 'Only managers' }, 403);
      const from = now - 7 * DAY, { results: sent } = await env.DB.prepare(`SELECT by, cid, count(*) n, max(at) a FROM ibx_msg WHERE co=? AND dir='out' AND at>? AND by IS NOT NULL AND by NOT LIKE '🤖%' AND by<>'📱 Phone' AND cid NOT LIKE '%@g.us' GROUP BY by, cid HAVING n>=2`).bind(co, from).all();
      const { results: done } = await env.DB.prepare(`SELECT cid, staff FROM cc_qa WHERE co=? AND at>?`).bind(co, now - 30 * DAY).all(), seen = new Set((done || []).map((d) => d.staff + '|' + d.cid));
      const by = {}; for (const r of sent || []) if (!seen.has(r.by + '|' + r.cid)) (by[r.by] = by[r.by] || []).push(r);
      // a fair sample: the same picks all week (seeded by the week number), 3 a person
      const wk = Math.floor((now + KW) / (7 * DAY)), hash = (s) => { let h = wk; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
      const cids = [...new Set(Object.values(by).flat().map((r) => r.cid))], names = {};
      if (cids.length) for (let i = 0; i < cids.length; i += 90) { const part = cids.slice(i, i + 90); const { results: cv } = await env.DB.prepare(`SELECT cid, name, wname, phone FROM ibx_conv WHERE co=? AND cid IN (${part.map(() => '?').join(',')})`).bind(co, ...part).all(); for (const c of cv || []) names[c.cid] = S(c.name || c.wname || c.phone, 60); }
      const sample = Object.entries(by).map(([staff, L]) => ({ staff, chats: L.sort((a, b) => hash(a.cid) - hash(b.cid)).slice(0, 3).map((r) => ({ cid: r.cid, n: r.n, at: r.a, name: names[r.cid] || '' })) }));
      const { results: rv } = await env.DB.prepare(`SELECT * FROM cc_qa WHERE co=? AND at>? ORDER BY at DESC LIMIT 300`).bind(co, now - 90 * DAY).all();
      return J({ sample, reviews: rv || [] });
    }
    if (v === 'out') {
      const days = Math.min(92, Math.max(1, +url.searchParams.get('days') || 30)), from = kwStart(kwDay()) - (days - 1) * DAY;
      const { results } = await env.DB.prepare(`SELECT o.res, o.cur, o.by_ by, o.at, o.cid, c.name, c.wname FROM cc_out o LEFT JOIN ibx_conv c ON c.co=o.co AND c.cid=o.cid WHERE o.co=? AND o.at>=? ORDER BY o.at DESC LIMIT 5000`).bind(co, from).all();
      return J({ outs: (results || []).map((r) => ({ res: r.res, cur: r.cur, by: r.by, at: r.at, cid: r.cid, name: S(r.name || r.wname, 60) })), days, list: OUTS });
    }
    // 💸 transfer requests made from a chat (the branch / desk follows them up)
    if (v === 'trq') {
      const { results } = await env.DB.prepare(`SELECT * FROM cc_trq WHERE co=? AND (st='new' OR at>?) ORDER BY CASE st WHEN 'new' THEN 0 ELSE 1 END, at DESC LIMIT 500`).bind(co, now - 30 * DAY).all();
      return J({ list: (results || []).map((a) => ({ ...a, by: a.by_, by_: undefined })), rates: await retailRates(env, co) });
    }
    // 🧾 a short summary of one chat, made here from the messages (nothing leaves the system)
    if (v === 'sum') {
      const cid = S(url.searchParams.get('cid'), 120); if (!cid) return J({ error: 'No chat' }, 400);
      const { results } = await env.DB.prepare(`SELECT dir, kind, txt, at, by FROM ibx_msg WHERE co=? AND cid=? ORDER BY at DESC LIMIT 80`).bind(co, cid).all();
      return J(chatSum((results || []).reverse(), now));
    }
    if (v === 'ral') {
      const R = await retailRates(env, co), { results } = await env.DB.prepare(`SELECT * FROM cc_ral WHERE co=? AND (st<>'sent' OR sent_at>?) ORDER BY CASE st WHEN 'hit' THEN 0 WHEN 'wait' THEN 1 ELSE 2 END, at DESC LIMIT 500`).bind(co, now - 14 * DAY).all();
      return J({ alerts: (results || []).map((a) => ({ ...a, by: a.by_, by_: undefined, now: R[a.cur] || null })), rates: R });
    }
    if (v === 'goals') {
      const G = await goalsOf(env, co), cfg = await callsCfg(env, co), m0 = kwStart(kwDay().slice(0, 8) + '01'), D = await staffDays(env, co, m0, now, cfg), today = kwDay(), U = await usersOf(env, co);
      const { results: late } = await env.DB.prepare(`SELECT who, count(*) n FROM ibx_conv WHERE co=? AND COALESCE(done,0)=0 AND COALESCE(hid,0)=0 AND last_dir='in' AND who IS NOT NULL AND cid NOT LIKE '%@g.us' AND last_at<? AND last_at>?`).bind(co, now - G.sla * 60e3, now - DAY).all();
      const L = Object.fromEntries((late || []).map((r) => [r.who, r.n])), nm = (by) => (U.find((u) => u.name === by || u.u === by) || {}).u || by;
      const met = (o, lt) => !!o && o.r >= G.replies && (med(o.w) == null || med(o.w) <= G.med) && (lt == null || lt <= G.late);
      const people = [...new Set(Object.values(D).flatMap((x) => Object.keys(x)))];
      const rows = people.map((by) => { const t = (D[today] || {})[by], late24 = L[nm(by)] || 0, dd = Object.entries(D).filter(([d]) => d < today && D[d][by]);
        const lateDay = (o) => o.w.filter((w) => w > G.sla).length;
        return { by, today: t ? { r: t.r, med: med(t.w), late: lateDay(t), waiting: late24, met: met(t, lateDay(t)) } : { r: 0, med: null, late: 0, waiting: late24, met: false }, month: { days: dd.length + (t ? 1 : 0), met: dd.filter(([, x]) => met(x[by], lateDay(x[by]))).length + (t && met(t, lateDay(t)) ? 1 : 0), r: Object.values(D).reduce((s, x) => s + ((x[by] || {}).r || 0), 0), med: med(Object.values(D).flatMap((x) => (x[by] || { w: [] }).w)) } }; }).sort((a, b) => b.month.met - a.month.met || b.month.r - a.month.r);
      return J({ goals: G, rows, month: kwDay().slice(0, 7), admin: !!me.admin });
    }
    if (v === 'ho') {
      const days = [kwDay(), kwDay(now - DAY)], L = []; for (const d of days) L.push(...pj(await kvGet(env, `x:cc:ho:${co}:${d}`), []).map((x) => ({ ...x, d })));
      return J({ handovers: L.sort((a, b) => b.at - a.at) });
    }
    if (v === 'rates') return J({ rates: await retailRates(env, co) });
    if (v === 'kb') return J({ kb: await kbOf(env, co), edit: isMgr(me) });
    if (v === 'cfg') return J({ cfg: await dcfgOf(env, co), users: await usersOf(env, co), admin: !!me.admin });
    if (v === 'status') {   // 🟢 who is available / busy / on a break, and break minutes today
      const ST = pj(await kvGet(env, `x:cc:st:${co}`), {}), LG = pj(await kvGet(env, `x:cc:stlog:${co}:${kwDay()}`), []), U = await usersOf(env, co), d0 = kwStart(kwDay()), mins = {};
      for (const u of U) { let t0 = null, st = 'on', brk = 0, busy = 0; const L = LG.filter((x) => x.u === u.u);
        for (const x of L) { if (t0 != null) { const m = (x.at - t0) / 60e3; if (st === 'brk') brk += m; if (st === 'busy') busy += m; } t0 = x.at; st = x.s; }
        if (t0 != null) { const m = (now - t0) / 60e3; if (st === 'brk') brk += m; if (st === 'busy') busy += m; }
        mins[u.u] = { brk: Math.round(brk), busy: Math.round(busy), n: L.filter((x) => x.s === 'brk').length }; }
      return J({ me: me.u, team: U.map((u) => ({ ...u, s: (ST[u.u] || {}).s || 'on', at: (ST[u.u] || {}).at || null, ...mins[u.u] })), day: d0 });
    }
    if (v === 'curlist') {   // 💱 customers who asked about a currency (counted from their messages; no text is returned)
      const cur = String(url.searchParams.get('cur') || '').toUpperCase(), days = Math.min(180, Math.max(7, +url.searchParams.get('days') || 90)), W = (CUR_WORDS().find(([c]) => c === cur) || [])[1];
      if (!W) return J({ error: 'Unknown currency' }, 400);
      const { results } = await env.DB.prepare(`SELECT cid, at, txt FROM ibx_msg WHERE co=? AND dir='in' AND at>? AND kind='text' AND cid NOT LIKE '%@g.us' AND txt IS NOT NULL ORDER BY at DESC LIMIT 40000`).bind(co, now - days * DAY).all();
      const by = {}; for (const m of results || []) if (W.test(m.txt)) { const o = (by[m.cid] = by[m.cid] || { n: 0, last: 0 }); o.n++; if (m.at > o.last) o.last = m.at; }
      const ids = Object.keys(by), C = {};
      for (let i = 0; i < ids.length; i += 90) { const part = ids.slice(i, i + 90); const { results: cv } = await env.DB.prepare(`SELECT cid, name, wname, phone, who, last_at FROM ibx_conv WHERE co=? AND cid IN (${part.map(() => '?').join(',')})`).bind(co, ...part).all(); for (const c of cv || []) C[c.cid] = c; }
      const done = pj(await kvGet(env, `x:cc:cmp:${co}:${cur}`), {}), R2 = await retailRates(env, co);
      return J({ cur, rate: R2[cur] || null, days, list: ids.map((cid) => ({ cid, name: S((C[cid] || {}).name || (C[cid] || {}).wname, 60), phone: S((C[cid] || {}).phone, 30), who: (C[cid] || {}).who || '', n: by[cid].n, last: by[cid].last, done: done[cid] || null })).sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || b.last - a.last).slice(0, 400), curs: CUR_WORDS().map(([c]) => c) });
    }
    if (v === 'board') {   // 📺 chats on the team screen: waiting now, the longest wait, answers today per person
      const G = await goalsOf(env, co), cfg = await callsCfg(env, co), d0 = kwStart(kwDay()), D = (await staffDays(env, co, d0, now, cfg))[kwDay()] || {};
      const { results: w } = await env.DB.prepare(`SELECT last_at, who FROM ibx_conv WHERE co=? AND COALESCE(done,0)=0 AND COALESCE(hid,0)=0 AND last_dir='in' AND cid NOT LIKE '%@g.us' AND last_at>?`).bind(co, now - DAY).all();
      const W = (w || []).map((c) => c.last_at).sort((a, b) => a - b), all = Object.values(D).flatMap((x) => x.w);
      return J({ waiting: W.length, longest: W.length ? now - W[0] : 0, late: W.filter((a) => now - a > G.sla * 60e3).length, sla: G.sla, answers: Object.values(D).reduce((s, x) => s + x.r, 0), med: med(all),
        staff: Object.entries(D).map(([by, x]) => ({ by, r: x.r, med: med(x.w) })).sort((a, b) => b.r - a.r).slice(0, 8) });
    }
    if (v === 'find') {
      const q = S(url.searchParams.get('q'), 60); if (q.length < 3) return J({ hits: [] });
      const d = q.replace(/\D/g, ''), like = '%' + q.replace(/[%_]/g, '') + '%';
      const { results } = await env.DB.prepare(`SELECT cid, name, wname, phone, last_at, who FROM ibx_conv WHERE co=? AND cid NOT LIKE '%@g.us' AND (name LIKE ? OR wname LIKE ? ${d.length >= 4 ? `OR replace(replace(phone,'+',''),' ','') LIKE ?` : ''}) ORDER BY last_at DESC LIMIT 20`).bind(...(d.length >= 4 ? [co, like, like, '%' + d + '%'] : [co, like, like])).all();
      return J({ hits: (results || []).map((c) => ({ cid: c.cid, name: S(c.name || c.wname, 60), phone: S(c.phone, 30), last_at: c.last_at, who: c.who || '' })) });
    }
    if (v === 'cust') {   // the desk part of a customer's file: complaints, chat results, rate alerts, quality reviews
      const t8 = tail8(url.searchParams.get('p')), cid = S(url.searchParams.get('cid'), 80);
      const { results: cv } = await env.DB.prepare(`SELECT cid FROM ibx_conv WHERE co=? AND (cid=? ${t8.length === 8 ? `OR (phone IS NOT NULL AND ${PH8}=?)` : ''}) LIMIT 6`).bind(...(t8.length === 8 ? [co, cid, t8] : [co, cid])).all();
      const ids = [...new Set([cid, ...(cv || []).map((c) => c.cid)].filter(Boolean))], q = ids.map(() => '?').join(',') || "''";
      const one = async (sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
      return J({ cases: await one(`SELECT id, at, rsn, txt, st, own, due, done_at FROM cc_case WHERE co=? AND (t8=? OR cid IN (${q})) ORDER BY at DESC LIMIT 30`, co, t8 || '-', ...ids),
        outs: await one(`SELECT res, cur, by_ by, at FROM cc_out WHERE co=? AND cid IN (${q}) ORDER BY at DESC LIMIT 30`, co, ...ids),
        ral: await one(`SELECT id, cur, target, st, hit_rate, at FROM cc_ral WHERE co=? AND (t8=? OR cid IN (${q})) ORDER BY at DESC LIMIT 20`, co, t8 || '-', ...ids) });
    }
    return J({ error: 'Unknown view' }, 400);
  }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.act === 'case_new') {
    const txt = S(b.txt, 600); if (!txt) return J({ error: 'Write what the complaint is about' }, 400);
    const id = 'c' + now.toString(36) + rid(3), dueH = Math.min(24 * 14, Math.max(1, +b.due || 24));
    const log = [{ at: now, by: who, t: 'opened' }];
    await env.DB.prepare(`INSERT INTO cc_case (co, id, at, src, cid, t8, num, name, rsn, txt, own, st, due, by_, log) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(co, id, now, ['chat', 'call', 'manual'].includes(b.src) ? b.src : 'manual', S(b.cid, 80) || null, tail8(b.num), S(b.num, 30), S(b.name, 60), CASE_RSN.includes(b.rsn) ? b.rsn : 'other', txt, S(b.own, 60) || me.u, 'open', now + dueH * H, who, JSON.stringify(log)).run();
    return J({ ok: true, id });
  }
  if (b.act === 'case_upd') {
    const c = await env.DB.prepare(`SELECT * FROM cc_case WHERE co=? AND id=?`).bind(co, S(b.id, 40)).first(); if (!c) return J({ error: 'Not found' }, 404);
    const log = pj(c.log, []), set = {};
    if (['open', 'work', 'done'].includes(b.st) && b.st !== c.st) { set.st = b.st; set.done_at = b.st === 'done' ? now : null; log.push({ at: now, by: who, t: b.st }); }
    if (b.own != null && S(b.own, 60) !== c.own) { set.own = S(b.own, 60); log.push({ at: now, by: who, t: 'owner', v: set.own }); }
    if (b.due) { set.due = now + Math.min(24 * 14, Math.max(1, +b.due)) * H; set.esc = null; log.push({ at: now, by: who, t: 'due', v: set.due }); }
    if (S(b.note, 400)) log.push({ at: now, by: who, t: 'note', v: S(b.note, 400) });
    const k = Object.keys(set); await env.DB.prepare(`UPDATE cc_case SET ${k.map((x) => x + '=?').concat('log=?').join(', ')} WHERE co=? AND id=?`).bind(...k.map((x) => set[x]), JSON.stringify(log.slice(-60)), co, c.id).run();
    return J({ ok: true });
  }
  if (b.act === 'qa_save') { if (!isMgr(me)) return J({ error: 'Only managers' }, 403); const s = [].concat(b.s || []).slice(0, QA_N).map((x) => Math.min(5, Math.max(1, Math.round(+x || 0)))); if (s.length < QA_N || s.some((x) => !x)) return J({ error: 'Give all 4 marks' }, 400);
    await env.DB.prepare(`INSERT INTO cc_qa (co, id, at, cid, staff, rev, s1, s2, s3, s4, note) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(co, 'q' + now.toString(36) + rid(3), now, S(b.cid, 80), S(b.staff, 60), who, ...s, S(b.note, 400)).run(); return J({ ok: true }); }
  if (b.act === 'out') { if (!OUTS.includes(b.res)) return J({ error: 'Pick a result' }, 400); const cid = S(b.cid, 80); if (!cid) return J({ error: 'No chat' }, 400);
    const cur = /^[A-Z]{3}$/.test(b.cur || '') ? b.cur : null, last = await env.DB.prepare(`SELECT at FROM cc_out WHERE co=? AND cid=? ORDER BY at DESC LIMIT 1`).bind(co, cid).first();
    if (last && now - last.at < 30 * 60e3) await env.DB.prepare(`UPDATE cc_out SET res=?, cur=?, by_=? WHERE co=? AND cid=? AND at=?`).bind(b.res, cur, who, co, cid, last.at).run();   // a change within 30 min replaces it
    else await env.DB.prepare(`INSERT INTO cc_out (co, cid, at, res, cur, by_, t8) VALUES (?,?,?,?,?,?,?)`).bind(co, cid, now, b.res, cur, who, tail8(b.num)).run();
    return J({ ok: true }); }
  if (b.act === 'ral_new') { const cur = String(b.cur || '').toUpperCase(), target = +b.target; if (!/^[A-Z]{3}$/.test(cur) || !(target > 0)) return J({ error: 'Pick the currency and the rate' }, 400); if (tail8(b.num).length < 8 && !b.cid) return J({ error: 'No number' }, 400);
    const R = await retailRates(env, co); if (!R[cur]) return J({ error: 'This currency is not in today\'s rates' }, 400); if (R[cur] >= target) return J({ error: `Today's rate is already ${R[cur]} — the target must be higher` }, 400);
    await env.DB.prepare(`INSERT INTO cc_ral (co, id, at, cid, t8, num, name, cur, target, st, by_) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(co, 'r' + now.toString(36) + rid(3), now, S(b.cid, 80) || null, tail8(b.num), S(b.num, 30), S(b.name, 60), cur, target, 'wait', who).run(); return J({ ok: true, now: R[cur] }); }
  if (b.act === 'trq_new') { const cur = String(b.cur || '').toUpperCase(), amt = +b.amt; if (!/^[A-Z]{3}$/.test(cur) || !(amt > 0)) return J({ error: 'Pick the currency and the amount' }, 400);
    const R = await retailRates(env, co), kwd = R[cur] ? Math.round((amt / R[cur]) * 1000) / 1000 : null, id = 't' + now.toString(36) + rid(3);
    await env.DB.prepare(`INSERT INTO cc_trq (co, id, at, cid, t8, num, name, cur, amt, kwd, br, note, st, by_) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(co, id, now, S(b.cid, 120) || null, tail8(b.num), S(b.num, 30), S(b.name, 60), cur, amt, kwd, S(b.br, 60), S(b.note, 300), 'new', who).run();
    return J({ ok: true, id, kwd, rate: R[cur] || null }); }
  if (b.act === 'trq_st') { const st = ['done', 'cancel', 'new'].includes(b.st) ? b.st : 'done'; await env.DB.prepare(`UPDATE cc_trq SET st=?, done_by=?, done_at=? WHERE co=? AND id=?`).bind(st, st === 'new' ? null : who, st === 'new' ? null : now, co, S(b.id, 40)).run(); return J({ ok: true }); }
  if (b.act === 'ral_del') { await env.DB.prepare(`DELETE FROM cc_ral WHERE co=? AND id=?`).bind(co, S(b.id, 40)).run(); return J({ ok: true }); }
  if (b.act === 'ral_sent') { const ids = [].concat(b.ids || []).slice(0, 100); if (ids.length) await env.DB.batch(ids.map((id) => env.DB.prepare(`UPDATE cc_ral SET st='sent', sent_at=? WHERE co=? AND id=?`).bind(now, co, S(id, 40)))); return J({ ok: true }); }
  if (b.act === 'status') {
    const s = ['on', 'busy', 'brk'].includes(b.s) ? b.s : 'on', u = me.admin && b.u ? S(b.u, 60) : me.u, k = `x:cc:st:${co}`, ST = pj(await kvGet(env, k), {});
    if ((ST[u] || {}).s === s) return J({ ok: true, s });
    ST[u] = { s, at: now }; await kvSet(env, k, ST);
    const lk = `x:cc:stlog:${co}:${kwDay()}`, LG = pj(await kvGet(env, lk), []); LG.push({ u, s, at: now }); await kvSet(env, lk, LG.slice(-600));
    // auto-assign follows at once: away people out, back people in (only those this step took out, or the shift sync)
    const ck = `co:${co}:ibx:cfg`, cfg = pj(await kvGet(env, ck), null);
    if (cfg && cfg.auto && cfg.auto.on) { const rk = `x:cc:stout:${co}`, OUT = pj(await kvGet(env, rk), []), who = (cfg.auto.who || []).slice();
      if (s !== 'on' && who.includes(u) && who.length > 1) { cfg.auto.who = who.filter((x) => x !== u); await kvSet(env, ck, cfg); if (!OUT.includes(u)) OUT.push(u); await kvSet(env, rk, OUT); }
      else if (s === 'on' && OUT.includes(u)) { if (!who.includes(u)) { cfg.auto.who = [...who, u]; await kvSet(env, ck, cfg); } await kvSet(env, rk, OUT.filter((x) => x !== u)); }
      await ccShiftSync(env, co, false).catch(() => {}); }
    return J({ ok: true, s });
  }
  if (b.act === 'kb_save') { if (!isMgr(me)) return J({ error: 'Only managers' }, 403);
    const L = [].concat(b.kb || []).slice(0, 300).map((x) => ({ id: S(x.id, 20) || rid(6), q: S(x.q, 160), a: String(x.a == null ? '' : x.a).replace(/\u0000/g, '').slice(0, 2000), g: S(x.g, 40) })).filter((x) => x.q && x.a);
    await kvSet(env, `x:cc:kb:${co}`, L); return J({ ok: true, n: L.length }); }
  if (b.act === 'cmp') { const cur = String(b.cur || '').toUpperCase(); if (!/^[A-Z]{3}$/.test(cur)) return J({ error: 'Currency' }, 400); const k = `x:cc:cmp:${co}:${cur}`, M = pj(await kvGet(env, k), {}), cid = S(b.cid, 80);
    if (b.undo) delete M[cid]; else M[cid] = { at: now, by: who }; for (const [c, x] of Object.entries(M)) if (now - x.at > 60 * DAY) delete M[c]; await kvSet(env, k, M); return J({ ok: true }); }
  if (b.act === 'dcfg') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const C = await dcfgOf(env, co);
    for (const k of ['reopen', 'prio', 'eod', 'csatCase']) if (k in b) C[k] = !!b[k];
    if ('prioWho' in b) C.prioWho = S(b.prioWho, 60); if ('prioSla' in b) { const x = Math.round(+b.prioSla); if (!(x >= 1 && x <= 120)) return J({ error: 'VIP answer time: 1–120 min' }, 400); C.prioSla = x; }
    await kvSet(env, `x:cc:dcfg:${co}`, C); return J({ ok: true }); }
  if (b.act === 'goal_cfg') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const G = await goalsOf(env, co);
    for (const [k, lo, hi] of [['med', 1, 240], ['late', 0, 100], ['replies', 0, 1000], ['sla', 1, 240]]) if (b[k] != null && b[k] !== '') { const x = Math.round(+b[k]); if (!(x >= lo && x <= hi)) return J({ error: `${k}: ${lo}–${hi}` }, 400); G[k] = x; }
    await kvSet(env, `x:cc:goal:${co}`, G); return J({ ok: true }); }
  return J({ error: 'Unknown action' }, 400);
}

// 🌙 today in numbers: chats answered, calls, complaints, transfers made, the best person
export async function daySummary(env, co) {
  await ensure(env); const now = Date.now(), d0 = kwStart(kwDay()), cfg = await callsCfg(env, co), D = (await staffDays(env, co, d0, now, cfg))[kwDay()] || {};
  const ans = Object.values(D).reduce((s, x) => s + x.r, 0), best = Object.entries(D).sort((a, b) => b[1].r - a[1].r)[0];
  const one = async (sql, ...a) => ((await env.DB.prepare(sql).bind(...a).first().catch(() => null)) || {}).n || 0;
  const calls = await one(`SELECT count(*) n FROM cc_calls WHERE co=? AND at>=? AND COALESCE(test,0)=0`, co, d0), cNew = await one(`SELECT count(*) n FROM cc_case WHERE co=? AND at>=?`, co, d0), cDone = await one(`SELECT count(*) n FROM cc_case WHERE co=? AND done_at>=?`, co, d0);
  const outs = await one(`SELECT count(*) n FROM cc_out WHERE co=? AND at>=?`, co, d0), tr = await one(`SELECT count(*) n FROM cc_out WHERE co=? AND at>=? AND res='transfer'`, co, d0);
  if (!ans && !calls && !cNew) return null;
  return { t: `🌙 Today: ${ans} answers · ${calls} calls · ${cNew} new complaints (${cDone} solved)`, b: `${outs ? `${tr}/${outs} chats became a transfer (${Math.round((tr / outs) * 100)}%) · ` : ''}${best ? `best: ${best[0]} (${best[1].r})` : ''}` };
}
// ⏱ every 5 minutes: complaints past their due time, customer rate alerts that were reached, and shift handovers
export async function cc2Tick(env, push) {
  const last = +(await kvGet(env, 'x:cc2:tick')) || 0; if (Date.now() - last < 5 * 60e3) return; await kvSet(env, 'x:cc2:tick', String(Date.now()));
  await ensure(env);
  const { results: cos } = await env.DB.prepare(`SELECT DISTINCT co FROM ibx_conv`).all().catch(() => ({ results: [] }));
  for (const { co } of cos || []) { try {
    const now = Date.now(), msgs = [];
    const { results: late } = await env.DB.prepare(`SELECT id, name, num, own FROM cc_case WHERE co=? AND st<>'done' AND due<? AND esc IS NULL`).bind(co, now).all();
    if ((late || []).length) { await env.DB.batch(late.map((c) => env.DB.prepare(`UPDATE cc_case SET esc=? WHERE co=? AND id=?`).bind(now, co, c.id))); msgs.push({ t: `📝 ${late.length} complaint${late.length === 1 ? '' : 's'} past the due time`, b: late.slice(0, 3).map((c) => `${c.name || c.num || '?'} (${c.own || '—'})`).join(' · ') }); }
    const R = await retailRates(env, co), { results: wait } = await env.DB.prepare(`SELECT id, cur, target, name, num FROM cc_ral WHERE co=? AND st='wait'`).bind(co).all();
    const hit = (wait || []).filter((a) => R[a.cur] >= a.target);
    if (hit.length) { await env.DB.batch(hit.map((a) => env.DB.prepare(`UPDATE cc_ral SET st='hit', hit_at=?, hit_rate=? WHERE co=? AND id=?`).bind(now, R[a.cur], co, a.id))); msgs.push({ t: `🎯 ${hit.length} customer rate alert${hit.length === 1 ? '' : 's'} reached`, b: hit.slice(0, 3).map((a) => `${a.name || a.num} ${a.cur} ${R[a.cur]}`).join(' · ') + ' — tell them from Customer Care desk' }); }
    // 🔄 a shift that ended in the last 20 minutes: the person's open chats are listed for the next shift
    const { sh, users } = await shiftsToday(env, co).catch(() => ({ sh: {}, users: [] })), nowM = kwMin(), d = kwDay(), hk = `x:cc:ho:${co}:${d}`, HO = pj(await kvGet(env, hk), []);
    for (const [u, s] of Object.entries(sh || {})) {
      const end = hm(s && (s.t2 || s.t)); if (end == null || s.st === 'off' || s.st === 'none') continue;
      const ago = nowM - end; if (ago < 0 || ago > 20 || HO.some((x) => x.u === u && x.end === end)) continue;
      const { results: open } = await env.DB.prepare(`SELECT cid, name, wname, phone, last_at, last_dir, note FROM ibx_conv WHERE co=? AND who=? AND COALESCE(done,0)=0 AND COALESCE(hid,0)=0 AND cid NOT LIKE '%@g.us' ORDER BY last_at DESC LIMIT 100`).bind(co, u).all();
      const chats = (open || []).map((c) => ({ cid: c.cid, name: S(c.name || c.wname || c.phone, 60), at: c.last_at, wait: c.last_dir === 'in', note: S(c.note, 160) }));
      HO.push({ u, name: (users.find((x) => x.u === u) || {}).name || u, end, at: now, chats });
      if (chats.length) msgs.push({ t: `🔄 ${(users.find((x) => x.u === u) || {}).name || u} ended the shift with ${chats.length} open chat${chats.length === 1 ? '' : 's'}`, b: `${chats.filter((c) => c.wait).length} waiting for an answer — hand them over in Customer Care desk` });
    }
    await kvSet(env, hk, HO.slice(-60));
    const DC = await dcfgOf(env, co), CCFG = await callsCfg(env, co);
    // 🔁 a closed chat where the customer wrote again: open it again for the same person (setting, off at first)
    { const sk = `x:cc:donesnap:${co}`, SN = pj(await kvGet(env, sk), null), { results: dn } = await env.DB.prepare(`SELECT cid, last_at, last_dir, who, name, wname FROM ibx_conv WHERE co=? AND done=1 AND cid NOT LIKE '%@g.us' AND last_at>?`).bind(co, now - 30 * DAY).all();
      const nx = {}, back = []; for (const c of dn || []) { const was = SN && SN[c.cid]; if (SN && was != null && c.last_at > was && c.last_dir === 'in') back.push(c); else nx[c.cid] = was != null ? was : c.last_at; }
      if (DC.reopen && back.length) { await env.DB.batch(back.map((c) => env.DB.prepare(`UPDATE ibx_conv SET done=0, unread=COALESCE(unread,0)+1, ver=? WHERE co=? AND cid=? AND done=1`).bind(now, co, c.cid))); msgs.push({ t: `🔁 ${back.length} customer${back.length === 1 ? '' : 's'} wrote again after the chat was closed`, b: back.slice(0, 3).map((c) => `${S(c.name || c.wname, 30)}${c.who ? ' → ' + c.who : ''}`).join(' · ') + ' — opened again' }); }
      else for (const c of back) nx[c.cid] = c.last_at;
      await kvSet(env, sk, nx); }
    // ⭐ VIP customers and open complaints: a shorter answer time, and (setting) new chats go to one person
    { const vip = pj(await kvGet(env, `x:cc:vip:${co}`), {}), { results: oc } = await env.DB.prepare(`SELECT t8, cid FROM cc_case WHERE co=? AND st<>'done'`).bind(co).all(), c8 = new Set((oc || []).map((x) => x.t8).filter(Boolean)), cc = new Set((oc || []).map((x) => x.cid).filter(Boolean));
      const { results: wt } = await env.DB.prepare(`SELECT cid, phone, name, wname, who, last_at FROM ibx_conv WHERE co=? AND COALESCE(done,0)=0 AND COALESCE(hid,0)=0 AND last_dir='in' AND cid NOT LIKE '%@g.us' AND last_at>?`).bind(co, now - DAY).all();
      const P = (wt || []).filter((c) => { const k = tail8(c.phone); return vip[k] || c8.has(k) || cc.has(c.cid); });
      if (DC.prio && DC.prioWho) { const nw = P.filter((c) => !c.who); if (nw.length) await env.DB.batch(nw.map((c, i) => env.DB.prepare(`UPDATE ibx_conv SET who=?, ver=? WHERE co=? AND cid=? AND (who IS NULL OR who='')`).bind(DC.prioWho, now + i, co, c.cid))); }
      const ak = `x:cc:prioal:${co}`, AL = pj(await kvGet(env, ak), {}), late = P.filter((c) => !after(c.last_at, CCFG) && now - c.last_at > DC.prioSla * 60e3 && AL[c.cid] !== c.last_at);
      if (late.length) { late.forEach((c) => (AL[c.cid] = c.last_at)); msgs.push({ t: `⭐ ${late.length} VIP / complaint chat${late.length === 1 ? '' : 's'} waiting over ${DC.prioSla} min`, b: late.slice(0, 3).map((c) => `${S(c.name || c.wname, 30)} (${c.who || '—'})`).join(' · ') }); }
      for (const [k, v] of Object.entries(AL)) if (now - v > 2 * DAY) delete AL[k]; await kvSet(env, ak, AL); }
    // 📝 a rating of 1 or 2 opens a complaint for the manager
    if (DC.csatCase) { const lk = `x:cc:csatlast:${co}`, last = +(await kvGet(env, lk)) || now - H, { results: bad } = await env.DB.prepare(`SELECT e.cid, e.by, e.v, e.at, c.name, c.wname, c.phone FROM ibx_ev e LEFT JOIN ibx_conv c ON c.co=e.co AND c.cid=e.cid WHERE e.co=? AND e.k LIKE 'csat%' AND e.at>? AND e.v BETWEEN 1 AND 2 ORDER BY e.at LIMIT 50`).bind(co, last).all();
      for (const e of bad || []) await env.DB.prepare(`INSERT OR IGNORE INTO cc_case (co, id, at, src, cid, t8, num, name, rsn, txt, own, st, due, by_, log) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(co, 'k' + e.at.toString(36) + tail8(e.phone), now, 'csat', e.cid, tail8(e.phone), S(e.phone, 30), S(e.name || e.wname, 60), 'service', `Low rating ${e.v}/5 — served by ${S(e.by, 40) || '—'}`, null, 'open', now + 24 * H, '🤖 Rating', JSON.stringify([{ at: now, by: '🤖', t: 'opened' }])).run();
      if ((bad || []).length) msgs.push({ t: `📝 ${bad.length} low rating${bad.length === 1 ? '' : 's'} — complaint opened`, b: bad.slice(0, 3).map((e) => `${S(e.name || e.wname, 30)} ${e.v}/5 (${S(e.by, 20)})`).join(' · ') });
      await kvSet(env, lk, String(Math.max(now - 60e3, ...(bad || []).map((e) => e.at)))); }
    // 🌙 the day in one line at 11 pm
    if (DC.eod && kwMin() >= 23 * 60 && kwMin() < 23 * 60 + 30) { const ek = `x:cc:eod:${co}`; if ((await kvGet(env, ek)) !== kwDay()) { await kvSet(env, ek, kwDay()); const e = await daySummary(env, co); if (e) msgs.push(e); } }
    if (msgs.length) { const ak = `x:cc:callalert:${co}`, A = pj(await kvGet(env, ak), {}), m = msgs[msgs.length - 1]; A.last = { id: 'desk' + now, at: new Date(now).toISOString(), t: m.t, b: m.b + (msgs.length > 1 ? ` (+${msgs.length - 1})` : '') }; await kvSet(env, ak, A); if (push) await push(co).catch(() => {}); }
  } catch (e) {} }
}

// 🧾 chat summary without AI: what the customer asked (last visit), what was done, what is left
export function chatSum(M, now) {
  const W = CUR_WORDS(), real = M.filter((m) => m.dir === 'in' || m.dir === 'out');
  if (!real.length) return { ask: '', done: '', left: '', n: 0 };
  // the last visit: messages after a 6-hour silence
  let s = 0; for (let i = real.length - 1; i > 0; i--) if (real[i].at - real[i - 1].at > 6 * 3600e3) { s = i; break; }
  const V = real.slice(s), ins = V.filter((m) => m.dir === 'in'), outs = V.filter((m) => m.dir === 'out');
  const text = ins.map((m) => String(m.txt || '')).join(' \n '), curs = [];
  for (const [c, re] of W) if (re.test(text) && !curs.includes(c)) curs.push(c);
  const nums = [...text.matchAll(/(?:^|\s)(\d{2,3}(?:[,.]\d{3})+|\d{3,7})(?:\s*(?:k|K|الف|ألف))?/g)].map((x) => x[1]).slice(0, 3);
  const kinds = {}; for (const m of ins) if (m.kind && m.kind !== 'text') kinds[m.kind] = (kinds[m.kind] || 0) + 1;
  const first = ins[0] ? String(ins[0].txt || '').replace(/\s+/g, ' ').trim().slice(0, 140) : '';
  const asks = /\?|؟|كم|سعر|rate|price|how much/i.test(text) ? 'price' : /حوال|تحويل|transfer|send|ارسل|أرسل/i.test(text) ? 'transfer' : /شكو|مشكل|complain|problem|تأخ|late|delay/i.test(text) ? 'problem' : '';
  const by = [...new Set(outs.map((m) => m.by).filter((x) => x && x !== '📱 Phone'))], last = real[real.length - 1];
  const wait = last.dir === 'in' ? Math.round((now - last.at) / 60e3) : 0;
  return { n: V.length, since: V[0].at, ask: first, topic: asks, curs: curs.slice(0, 4), nums, media: kinds, ins: ins.length, outs: outs.length, by: by.slice(0, 3),
    lastOut: outs.length ? String(outs[outs.length - 1].txt || '').replace(/\s+/g, ' ').trim().slice(0, 120) : '', turn: last.dir === 'in' ? 'us' : 'customer', wait };
}
