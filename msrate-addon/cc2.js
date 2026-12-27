// 🗂 Customer Care desk (add-on): complaints with an owner and a due time, weekly quality reviews of chats, the result
// of each closed chat (transfer / rate only / complaint / no answer), customer rate alerts, the shift handover, daily
// targets per person, and a search for any customer. Message text is never read here.
import { cfgOf as callsCfg, after } from './calls.js';
import { shiftsToday } from './cc.js';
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
    `CREATE INDEX IF NOT EXISTS cc_out_at ON cc_out (co, at)`, `CREATE INDEX IF NOT EXISTS cc_case_st ON cc_case (co, st)`]) await env.DB.prepare(s).run();
  ready = true;
}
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
  if (b.act === 'ral_del') { await env.DB.prepare(`DELETE FROM cc_ral WHERE co=? AND id=?`).bind(co, S(b.id, 40)).run(); return J({ ok: true }); }
  if (b.act === 'ral_sent') { const ids = [].concat(b.ids || []).slice(0, 100); if (ids.length) await env.DB.batch(ids.map((id) => env.DB.prepare(`UPDATE cc_ral SET st='sent', sent_at=? WHERE co=? AND id=?`).bind(now, co, S(id, 40)))); return J({ ok: true }); }
  if (b.act === 'goal_cfg') { if (!me.admin) return J({ error: 'Only the admin' }, 403); const G = await goalsOf(env, co);
    for (const [k, lo, hi] of [['med', 1, 240], ['late', 0, 100], ['replies', 0, 1000], ['sla', 1, 240]]) if (b[k] != null && b[k] !== '') { const x = Math.round(+b[k]); if (!(x >= lo && x <= hi)) return J({ error: `${k}: ${lo}–${hi}` }, 400); G[k] = x; }
    await kvSet(env, `x:cc:goal:${co}`, G); return J({ ok: true }); }
  return J({ error: 'Unknown action' }, 400);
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
    if (msgs.length) { const ak = `x:cc:callalert:${co}`, A = pj(await kvGet(env, ak), {}), m = msgs[msgs.length - 1]; A.last = { id: 'desk' + now, at: new Date(now).toISOString(), t: m.t, b: m.b + (msgs.length > 1 ? ` (+${msgs.length - 1})` : '') }; await kvSet(env, ak, A); if (push) await push(co).catch(() => {}); }
  } catch (e) {} }
}
