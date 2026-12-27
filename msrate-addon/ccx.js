// 💬 Customer Care extras (add-on): a card for every customer in the chats page, VIP / warning tags, and the
// follow-up lists (after-hours chats, customers who did not come back, chats waiting too long), customer ratings
// and the currencies customers ask about. Message text is only scanned here for currency names and is never sent out.
import { cfgOf, after } from './calls.js';
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const KW = 3 * 3600e3, H = 3600e3, DAY = 864e5;
const tail8 = (n) => String(n || '').replace(/\D/g, '').slice(-8);
const PH8 = "substr(replace(replace(replace(phone,'+',''),' ',''),'-',''),-8)";
export const canCcx = (me) => !!(me && (me.admin || (me.perms || []).includes('customers.dash') || (me.pages || []).includes('customers')));
const nmOf = (c) => S(c.name || c.wname || c.phone || c.cid, 60);
async function tagsOf(env, co) { return { vip: pj(await kvGet(env, `x:cc:vip:${co}`), {}), warn: pj(await kvGet(env, `x:cc:warn:${co}`), {}), block: pj(await kvGet(env, `x:cc:block:${co}`), {}) }; }

// the currencies customers ask about: words and codes → currency
const CUR = { INR: ['inr', 'india', 'indian', 'rupee', 'هند', 'روبي', 'روبية'], EGP: ['egp', 'egypt', 'مصر', 'مصري', 'جنيه'], PHP: ['php', 'peso', 'philippine', 'فلبين', 'بيسو'], PKR: ['pkr', 'pakistan', 'باكستان'], BDT: ['bdt', 'bangladesh', 'taka', 'بنغلاد', 'تاكا'], LKR: ['lkr', 'sri lanka', 'سريلانك', 'سيريلانك'], NPR: ['npr', 'nepal', 'نيبال'],
  USD: ['usd', 'dollar', 'دولار'], EUR: ['eur', 'euro', 'يورو'], GBP: ['gbp', 'pound sterling', 'british', 'استرليني', 'إسترليني'], SAR: ['sar', 'saudi', 'سعود', 'ريال سعودي'], AED: ['aed', 'dirham', 'emirat', 'امارات', 'إمارات', 'درهم'], JOD: ['jod', 'jordan', 'اردن', 'أردن'], LBP: ['lbp', 'lebanon', 'لبنان'], SYP: ['syp', 'syria', 'سوري'], TRY: ['turkey', 'turkish', 'تركي', 'ترك'], IDR: ['idr', 'indonesia', 'اندونيس', 'إندونيس'], CNY: ['cny', 'yuan', 'china', 'صين', 'يوان'], ETB: ['etb', 'ethiopia', 'اثيوبي', 'إثيوبي'], SDG: ['sdg', 'sudan', 'سودان'], MAD: ['mad', 'morocc', 'مغرب'] };
const rx = (a) => a.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
// Latin words need a word start (so "try" is not inside "country"); Arabic words can carry ال / ب / لل before them
export const CUR_WORDS = () => WORD;
const WORD = Object.entries(CUR).map(([c, w]) => { const la = w.filter((x) => /^[ -~]+$/.test(x)), ar = w.filter((x) => !/^[ -~]+$/.test(x));
  return [c, new RegExp([la.length ? '(^|[^a-z])(' + rx(la) + ')' : '', ar.length ? '(' + rx(ar) + ')' : ''].filter(Boolean).join('|'), 'i')]; });

export async function ccxApi(req, env, me, url) {
  if (!canCcx(me)) return J({ error: 'No permission' }, 403);
  const co = me.co, who = me.name || me.u, now = Date.now(), v = url.searchParams.get('v') || '';
  if (req.method === 'GET' && v === 'tags') return J(await tagsOf(env, co));
  if (req.method === 'GET' && v === 'cust') {
    const t8 = tail8(url.searchParams.get('p')), cid0 = S(url.searchParams.get('cid'), 80); if (t8.length < 8 && !cid0) return J({ error: 'Bad number' }, 400);
    const { results: cv } = await env.DB.prepare(`SELECT cid, name, wname, phone, last_at, who, note, done FROM ibx_conv WHERE co=? AND (cid=? ${t8.length === 8 ? `OR (phone IS NOT NULL AND ${PH8}=?)` : ''}) ORDER BY last_at DESC LIMIT 6`).bind(...(t8.length === 8 ? [co, cid0, t8] : [co, cid0])).all();
    const ids = (cv || []).map((c) => c.cid); let st = {}, last = null, calls = null;
    if (ids.length) { const q = ids.map(() => '?').join(',');
      st = (await env.DB.prepare(`SELECT count(*) n, sum(dir='in') i, min(at) a, max(at) b, count(DISTINCT date((at+${KW})/1000,'unixepoch')) d FROM ibx_msg WHERE co=? AND cid IN (${q}) AND dir IN ('in','out')`).bind(co, ...ids).first()) || {};
      last = await env.DB.prepare(`SELECT by, at FROM ibx_msg WHERE co=? AND cid IN (${q}) AND dir='out' AND by IS NOT NULL AND by NOT LIKE '🤖%' ORDER BY at DESC LIMIT 1`).bind(co, ...ids).first(); }
    if (t8.length === 8) calls = await env.DB.prepare(`SELECT count(*) n, max(at) b, sum(st='new' AND dir='in') w FROM cc_calls WHERE co=? AND t8=? AND test=0`).bind(co, t8).first().catch(() => null);
    const T = await tagsOf(env, co);
    return J({ t8, name: cv && cv[0] ? nmOf(cv[0]) : '', chats: (cv || []).length, msgs: st.n || 0, inN: st.i || 0, first: st.a || null, lastAt: st.b || null, days: st.d || 0, lastBy: last ? S(last.by, 60) : '', lastByAt: last ? last.at : null, owner: cv && cv[0] ? cv[0].who || '' : '',
      notes: (cv || []).map((c) => S(c.note, 300)).filter(Boolean).slice(0, 3), calls: calls ? { n: calls.n || 0, last: calls.b || null, wait: calls.w || 0 } : null, vip: !!T.vip[t8], warn: T.warn[t8] || null, block: !!T.block[t8] });
  }
  if (req.method === 'GET' && v === 'lists') {
    const cfg = await cfgOf(env, co), days = Math.min(30, Math.max(1, +url.searchParams.get('days') || 7)), T = await tagsOf(env, co), FU = pj(await kvGet(env, `x:cc:fu:${co}`), {});
    const { results: cv } = await env.DB.prepare(`SELECT cid, name, wname, phone, last_at, last_dir, who, unread, done FROM ibx_conv WHERE co=? AND COALESCE(hid,0)=0 AND cid NOT LIKE '%@g.us' AND last_at>? ORDER BY last_at DESC LIMIT 3000`).bind(co, now - 14 * DAY).all();
    const row = (c) => ({ cid: c.cid, name: nmOf(c), phone: S(c.phone, 30), at: c.last_at, who: c.who || '', unread: c.unread || 0, vip: !!T.vip[tail8(c.phone)], warn: !!T.warn[tail8(c.phone)] });
    const open = (cv || []).filter((c) => !c.done && c.last_dir === 'in' && !T.block[tail8(c.phone)]);
    const afterL = open.filter((c) => now - c.last_at < 36 * H && after(c.last_at, cfg)).map(row);
    const nowAfter = after(now, cfg), staleL = nowAfter ? [] : open.filter((c) => now - c.last_at > H && !after(c.last_at, cfg)).map((c) => ({ ...row(c), min: Math.round((now - c.last_at) / 60e3) })).sort((a, b) => b.min - a.min).slice(0, 100);
    // came, got an answer, did not write again for 2–7 days
    const quiet = (cv || []).filter((c) => c.last_dir === 'out' && now - c.last_at > 2 * DAY && now - c.last_at < 7 * DAY && !(FU[c.cid] >= c.last_at) && !T.block[tail8(c.phone)]).slice(0, 300);
    let fuL = []; if (quiet.length) { const q = quiet.map(() => '?').join(','); const { results: li } = await env.DB.prepare(`SELECT cid, max(at) a, count(*) n FROM ibx_msg WHERE co=? AND dir='in' AND cid IN (${q}) AND at>? GROUP BY cid`).bind(co, ...quiet.map((c) => c.cid), now - 14 * DAY).all();
      const LI = Object.fromEntries((li || []).map((x) => [x.cid, x])); fuL = quiet.filter((c) => LI[c.cid]).map((c) => ({ ...row(c), asked: LI[c.cid].a, n: LI[c.cid].n })).sort((a, b) => (b.vip ? 1 : 0) - (a.vip ? 1 : 0) || b.asked - a.asked).slice(0, 100); }
    // ratings (when the system's rating message is on)
    const { results: rt } = await env.DB.prepare(`SELECT e.cid, e.by, e.v, e.at, c.name, c.wname, c.phone FROM ibx_ev e LEFT JOIN ibx_conv c ON c.co=e.co AND c.cid=e.cid WHERE e.co=? AND e.k LIKE 'csat%' AND e.at>? AND e.v IS NOT NULL ORDER BY e.at DESC LIMIT 2000`).bind(co, now - days * DAY).all().catch(() => ({ results: [] }));
    const R = {}; for (const r of rt || []) { const o = (R[r.by || '—'] = R[r.by || '—'] || { n: 0, s: 0, low: 0 }); o.n++; o.s += +r.v || 0; if (+r.v <= 2) o.low++; }
    const ratings = { on: !!(pj(await kvGet(env, `co:${co}:ibx:cfg`), {}).csat || {}).on, staff: Object.entries(R).map(([by, o]) => ({ by, n: o.n, avg: o.s / o.n, low: o.low })).sort((a, b) => b.n - a.n), low: (rt || []).filter((r) => +r.v <= 2).slice(0, 30).map((r) => ({ cid: r.cid, by: r.by || '', v: r.v, at: r.at, name: nmOf(r) })) };
    // currencies asked about (customer text messages, counted only)
    const { results: tx } = await env.DB.prepare(`SELECT txt, at FROM ibx_msg WHERE co=? AND dir='in' AND kind='text' AND at>? AND cid NOT LIKE '%@g.us' ORDER BY at DESC LIMIT 6000`).bind(co, now - days * DAY).all();
    const CC = {}, HR = Array(24).fill(0); let asked = 0;
    for (const m of tx || []) { const s = String(m.txt || '').slice(0, 400); let hit = false; for (const [c, re] of WORD) if (re.test(s)) { const o = (CC[c] = CC[c] || { n: 0, h: Array(24).fill(0) }); o.n++; o.h[new Date(m.at + KW).getUTCHours()]++; hit = true; } if (hit) { asked++; HR[new Date(m.at + KW).getUTCHours()]++; } }
    const curs = Object.entries(CC).map(([c, o]) => ({ c, n: o.n, peak: o.h.indexOf(Math.max(...o.h)) })).sort((a, b) => b.n - a.n);
    return J({ cfg: { open: cfg.open, close: cfg.close, morning: pj(await kvGet(env, `x:cc:am:txt:${co}`), null) || 'Good morning! Sorry for the late answer — we are open now. How can we help you?' }, nowAfter, after: afterL, stale: staleL, follow: fuL, ratings, curs, asked, msgs: (tx || []).length, hours: HR, days });
  }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.act === 'tag') { const t8 = tail8(b.p); if (t8.length < 8) return J({ error: 'Bad number' }, 400); const tag = b.tag;
    const vk = `x:cc:vip:${co}`, wk = `x:cc:warn:${co}`, V = pj(await kvGet(env, vk), {}), W = pj(await kvGet(env, wk), {});
    if (tag === 'vip') { V[t8] = 1; delete W[t8]; } else if (tag === 'warn') { W[t8] = { note: S(b.note, 120), by: who, at: now }; delete V[t8]; } else { delete V[t8]; delete W[t8]; }
    await kvSet(env, vk, V); await kvSet(env, wk, W); return J({ ok: true }); }
  if (b.act === 'fu') { const k = `x:cc:fu:${co}`, F = pj(await kvGet(env, k), {}); for (const cid of [].concat(b.cid || []).slice(0, 100)) F[S(cid, 80)] = now; for (const [c, t] of Object.entries(F)) if (now - t > 30 * DAY) delete F[c]; await kvSet(env, k, F); return J({ ok: true }); }
  if (b.act === 'amtxt') { if (!me.admin) return J({ error: 'Only the admin' }, 403); await kvSet(env, `x:cc:am:txt:${co}`, JSON.stringify(S(b.txt, 500))); return J({ ok: true }); }
  return J({ error: 'Unknown action' }, 400);
}

// ⏱ chats waiting over an hour during working hours → one alert per chat to the admins
export async function ccxTick(env, push) {
  const last = +(await kvGet(env, 'x:ccx:tick')) || 0; if (Date.now() - last < 5 * 60e3) return; await kvSet(env, 'x:ccx:tick', String(Date.now()));
  const { results: cos } = await env.DB.prepare(`SELECT DISTINCT co FROM ibx_conv`).all().catch(() => ({ results: [] }));
  for (const { co } of cos || []) { try {
    const cfg = await cfgOf(env, co), now = Date.now(); if (after(now, cfg)) continue;
    const { results } = await env.DB.prepare(`SELECT cid, name, wname, phone, last_at, who FROM ibx_conv WHERE co=? AND COALESCE(done,0)=0 AND COALESCE(hid,0)=0 AND last_dir='in' AND who IS NOT NULL AND who<>'' AND cid NOT LIKE '%@g.us' AND last_at<? AND last_at>?`).bind(co, now - H, now - 2 * DAY).all();
    const L = (results || []).filter((c) => !after(c.last_at, cfg)); const k = `x:ccx:stale:${co}`, seen = pj(await kvGet(env, k), {}), fresh = L.filter((c) => seen[c.cid] !== c.last_at);
    const keep = {}; for (const c of L) keep[c.cid] = c.last_at; await kvSet(env, k, keep);
    if (!fresh.length) continue;
    const by = {}; for (const c of fresh) by[c.who] = (by[c.who] || 0) + 1;
    const ak = `x:cc:callalert:${co}`, A = pj(await kvGet(env, ak), {}); A.last = { id: 'stale' + now, at: new Date(now).toISOString(), t: `💬 ${fresh.length} chat${fresh.length === 1 ? '' : 's'} waiting over 1 hour`, b: Object.entries(by).map(([w, n]) => `${w} ${n}`).join(' · ') + ' — open Customer follow-up to move them' };
    await kvSet(env, ak, A); if (push) await push(co).catch(() => {});
  } catch (e) {} }
}
// ☀️ Sunday morning: last week's chats in one line
export async function ccxWeekly(env, co) {
  if (new Date(Date.now() + KW).getUTCDay() !== 0) return [];
  const d0 = Date.parse(new Date(Date.now() + KW).toISOString().slice(0, 10) + 'T00:00:00+03:00');
  const r = await env.DB.prepare(`SELECT count(DISTINCT cid) c, sum(dir='in') i, sum(dir='out') o FROM ibx_msg WHERE co=? AND at>=? AND at<? AND dir IN ('in','out') AND cid NOT LIKE '%@g.us'`).bind(co, d0 - 7 * DAY, d0).first();
  return r && r.c ? [`💬 Last week: ${r.c} chats · ${r.i || 0} messages in · ${r.o || 0} answers — weekly picture in Customer follow-up`] : [];
}
