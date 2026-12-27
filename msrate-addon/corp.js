// 🏢 Corporate rates (asked 23 Dec): one table like the dealing-room sheet — USD inter-bank rate typed by hand, each currency's
// rate against the dollar (IBR) from the live market (or the CBK cross when there is none), the KWD inter-bank and CBK rates
// worked out from them, our margins → the corporate BUY / SELL prices. Three pages use it:
//   Corporate Cost Rate (Pricing; who may open Rate Cost)   → everything, edits the costs and margins
//   Corporate Internal List (Pricing; who may open Rate list)   → BUY / SELL only; Active and notes (rate list edit right)
//   Corporate Rate Post     (Market; who may open Rate list)    → the pictures for customers + quotes
// kv x:corp:<co> = { usdIb, usdCbk, base:'ib'|'cbk', dec, cur:[{ c, ibr, ms, mb, on, note, sell, buy }], at, by }
//    ibr = the IBR used when saved (kept fixed until the next save); ms / mb = margins in fils per 1 unit;
//    sell / buy = a price typed by hand in the rate list (wins over cost + margin), null = worked out
// kv x:corp:h:<co> = the last 300 saves [{ at, by, what, usdIb, usdCbk, rows:[{ c, ibr, ib, cbk, buy, sell }] }]
// kv x:corp:q:<co> = the last 300 quotes [{ id, at, by, company, c, side, amt, rate, kwd }]
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v));
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const P = (s, d) => { try { return JSON.parse(s) ?? d; } catch (e) { return d; } };
// 🧾 a quote is sent → accepted / rejected by staff; while sent its rate is locked until `until`, then it reads as expired
const qState = (q) => (q.st === 'accepted' || q.st === 'rejected' || q.st === 'hold' ? q.st : q.until && Date.parse(q.until) < Date.now() ? 'expired' : 'sent');
const qOut = (L) => L.map((q) => ({ ...q, st: qState(q) }));
const qFor = (me, L) => (canCost(me) ? qOut(L) : qOut(L).map(({ cost, ...q }) => q));
const kwTime = (iso) => { const d = new Date(Date.parse(iso) + 3 * 3600e3), p = (n) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).slice(2)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
// the authorized companies (Corporate Registration) to pick in a quotation
const kwMonth = (iso) => new Date(Date.parse(iso) + 3 * 3600e3).toISOString().slice(0, 7);
const rTok = (n) => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(n)); return [...b].map((x) => a[x % a.length]).join(''); };
// 📏 monthly limit per company: typed here (x:corp:lim:<co>), else the "expected monthly amount" from its KYC; used = accepted quotes this month
const usedOf = (Q, cid, month) => Math.round(Q.filter((q) => q.cid === cid && qState(q) === 'accepted' && kwMonth(q.at) === month).reduce((s, q) => s + (+q.kwd || 0), 0) * 1000) / 1000;
// 📶 price by amount: kv x:corp:tier:<co> = { USD: [{ upTo, f }] } — f = fils per unit better for amounts up to upTo (null = above)
export const tierFils = (T, c, amt) => { const L = (T && T[c]) || []; for (const x of L) if (x && (x.upTo == null || amt <= +x.upTo)) return +x.f || 0; return 0; };
// 🔔 a phone alert to the admins (the push itself is empty: the phone reads /api/changes, which shows the newest alert)
async function corpNotify(env, co, t, b, push) { const k = `x:corp:alert:${co}`, st = P(await kvGet(env, k), { sent: {} }); st.last = { id: 'r' + Date.now(), at: new Date().toISOString(), t, b }; await kvPut(env, k, st).run(); if (push) await push(co).catch(() => {}); }
export const corpCos0 = async (env, co) => { const M = P(await kvGet(env, `x:corp:cm:${co}`), {}); return P(await kvGet(env, `x:corp:regs:${co}`), []).filter((x) => x.st === 'authorized' || x.review).map((x) => ({ id: x.id, name: x.name, d: (M[x.id] || {}).d || 0, risk: x.risk || '' })).sort((a, b) => a.name.localeCompare(b.name)); };
const corpCos = async (env, co) => { const L = await corpCos0(env, co), LIM = P(await kvGet(env, `x:corp:lim:${co}`), {}), IX = P(await kvGet(env, `x:corp:regs:${co}`), []), Q = P(await kvGet(env, `x:corp:q:${co}`), []), mo = kwMonth(new Date().toISOString());
  return L.map((c) => { const ix = IX.find((x) => x.id === c.id) || {}, set = +LIM[c.id] || 0; return { ...c, lim: set || +ix.amt || 0, limSrc: set ? 'set' : ix.amt ? 'kyc' : '', used: usedOf(Q, c.id, mo) }; }); };
const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/,/g, '')); return isFinite(n) ? n : null; };

// currencies quoted as "US dollars for 1 unit" (EUR 1.0695); every other one as "units for 1 US dollar" (CAD 1.4334)
const DIRECT = new Set(['EUR', 'GBP', 'AUD', 'NZD']);
const DEF = ['USD', 'EUR', 'GBP', 'CAD', 'AED', 'SAR', 'QAR', 'OMR', 'BHD'];
// live quotes the system reads (world cache, Yahoo names)
const LIVE = { EUR: 'EURUSD=X', GBP: 'GBPUSD=X', AUD: 'AUDUSD=X', NZD: 'NZDUSD=X' };

// 🔐 rights per role (Users & roles → Corporate): kv x:corp:roles:<co> = { <role id>: { cost, see, edit, post, quote } }.
//    see = Corporate Internal List, post = Corporate Rate Post (a set saved before 'post' existed: post follows see).
//    A role not set there keeps the old rule (Rate Cost page → cost; Rate list → list and posts; Rate list edit → edit).
export const RIGHTS = ['cost', 'see', 'edit', 'post', 'quote', 'reg', 'auth'];
export async function corpRights(env, me) {
  if (me.admin) return { see: true, cost: true, edit: true, post: true, quote: true, reg: true, auth: true };
  const set = P(await kvGet(env, `x:corp:roles:${me.co}`), {}), r = set[me.role];
  if (r) { const o = Object.fromEntries(RIGHTS.map((k) => [k, !!r[k]])); if (!('post' in r)) o.post = !!r.see; if (o.cost || o.edit) o.see = true; if (o.quote) o.post = true; return o; }
  const cost = me.pages.includes('cost'), see = cost || me.pages.includes('ratelist');
  return { see, cost, edit: me.perms.includes('ratelist.edit'), post: see, quote: see, reg: false, auth: false };
}
// the menu pages a role may open (added to /api/me so the menu shows them)
export async function corpPages(env, co, role, pages, perms) {
  const r = await corpRights(env, { admin: role === 'admin', co, role, pages: pages || [], perms: perms || [] });
  return [r.cost && 'corpcost', r.see && 'corplist', r.post && 'corpposts', (r.reg || r.auth) && 'corpreg'].filter(Boolean);
}
export const canCost = (me) => (me.kxc ? me.kxc.cost : me.admin || me.pages.includes('cost'));
export const canPost = (me) => (me.kxc ? me.kxc.post || me.kxc.see : me.admin || me.pages.includes('ratelist') || me.pages.includes('cost'));
export const canSee = (me) => (me.kxc ? me.kxc.see : me.admin || me.pages.includes('ratelist') || me.pages.includes('cost'));
const canEdit = (me) => (me.kxc ? me.kxc.edit : me.admin || me.perms.includes('ratelist.edit'));
const canQuote = (me) => (me.kxc ? me.kxc.quote : canSee(me));

export async function market(env, co) {
  const [cbk, world, posts] = await Promise.all([kvGet(env, 'cbk'), kvGet(env, 'world:cache:KWD'), kvGet(env, `co:${co}:posts:state`)]);
  const c = P(cbk, {}), w = P(world, {}), F = {}, N = {};
  (c.rows || []).forEach((r) => { if (r && r.code && r.fils > 0) { F[r.code] = r.fils / 1000; N[r.code] = r.name || r.code; } });
  const q = w.q || {}, live = (cur) => { const k = LIVE[cur] || cur + '=X', p = q[k] && q[k].p; return p > 0 ? p : null; };
  return { cbkDate: c.date || null, F, N, live, liveAt: w.at || null, logo: P(posts, {}).logo || null };
}
// IBR now: live market, else the CBK cross (EUR: CBK EUR ÷ CBK USD; CAD: CBK USD ÷ CBK CAD)
function ibrNow(m, cur) {
  if (cur === 'USD') return { v: 1, src: 'fixed' };
  const l = m.live(cur); if (l) return { v: l, src: 'live' };
  if (m.F[cur] > 0 && m.F.USD > 0) return { v: DIRECT.has(cur) ? m.F[cur] / m.F.USD : m.F.USD / m.F[cur], src: 'cbk' };
  return { v: null, src: 'none' };
}
const toKwd = (cur, usdK, ibr) => (cur === 'USD' ? usdK : usdK > 0 && ibr > 0 ? (DIRECT.has(cur) ? usdK * ibr : usdK / ibr) : null);
const r6 = (v) => (v == null ? null : Math.round(v * 1e8) / 1e8);

export function rowsOf(cfg, m) {
  const base = cfg.base === 'cbk' ? 'cbk' : 'ib';
  return (cfg.cur || []).map((x) => {
    const now = ibrNow(m, x.c), ibr = x.c === 'USD' ? 1 : num(x.ibr) || now.v;
    const ib = toKwd(x.c, num(cfg.usdIb), ibr), cbk = toKwd(x.c, num(cfg.usdCbk) || m.F.USD || null, x.c === 'USD' ? 1 : num(x.ibrC) || ibr), b = base === 'cbk' ? cbk : ib;
    const ms = num(x.ms) || 0, mb = num(x.mb) || 0;
    const sellC = b != null ? b + ms / 1000 : null, buyC = b != null ? b - mb / 1000 : null;
    const sell = num(x.sell) || sellC, buy = num(x.buy) || buyC;
    return { c: x.c, name: m.N[x.c] || x.c, direct: DIRECT.has(x.c), ibr: r6(ibr), ibrC: num(x.ibrC) ? r6(num(x.ibrC)) : null, ibrNow: r6(now.v), ibrSrc: x.c === 'USD' ? 'fixed' : num(x.ibr) ? 'saved' : now.src, nowSrc: now.src,
      ib: r6(ib), cbk: r6(cbk), cost: r6(b), cbkOwn: m.F[x.c] || null, ms, mb, sellCost: r6(sellC), buyCost: r6(buyC), sell: r6(sell), buy: r6(buy),
      sellHand: !!num(x.sell), buyHand: !!num(x.buy), on: x.on !== false, note: String(x.note || '').slice(0, 120),
      // profit for 100,000 units of the currency, against the rate the prices come from (inter bank or CBK)
      pSell: sell != null && b != null ? r6((b - sell) * 1e5) : null, pBuy: buy != null && b != null ? r6((b - buy) * 1e5) : null };
  });
}
// 🔴 currencies whose price is over cost (a loss with profit = cost − price), KWD for 1,000 units
function lossOf(cfg, m) { return rowsOf(cfg, m).filter((r) => r.on && r.sell > 0 && r.cost > 0 && r.sell - r.cost > 1e-9).map((r) => ({ c: r.c, price: (r.sell * 1000).toFixed(3), cost: (r.cost * 1000).toFixed(3), p1m: Math.round((r.cost - r.sell) * 1e6) })); }
export async function corpToday(env, co) {
  const cfg = await load(env, co), m = await market(env, co), rows = rowsOf(cfg, m).filter((r) => r.on && r.sell > 0 && r.cost > 0);
  const Q = P(await kvGet(env, `x:corp:q:${co}`), []), RQ = P(await kvGet(env, `x:corp:qr:${co}`), []);
  return { loss: lossOf(cfg, m), margins: rows.map((r) => ({ c: r.c, p1m: Math.round((r.cost - r.sell) * 1e6) })).sort((a, b) => a.p1m - b.p1m),
    quotesWaiting: Q.filter((q) => q.st === 'sent' && (!q.until || Date.parse(q.until) > Date.now())).length, requests: RQ.filter((x) => x.st === 'new').length, savedAt: cfg.at };
}
// 🌙 23:00 Kuwait: the day's corporate margins on the admins' phones, once a day
export async function corpNightly(env, co, push) {
  const kw = new Date(Date.now() + 3 * 3600e3), day = kw.toISOString().slice(0, 10); if (kw.getUTCHours() !== 23 || kw.getUTCMinutes() > 30) return false;
  const k = `x:corp:night:${co}`; if ((await kvGet(env, k)) === day) return false; await kvPut(env, k, day).run();
  const T = await corpToday(env, co); if (!T.margins.length) return false;
  const f = (n) => (n > 0 ? '+' : '') + n.toLocaleString('en-US');
  await corpNotify(env, co, '🌙 Corporate margins today', T.margins.slice().reverse().slice(0, 6).map((x) => `${x.c} ${f(x.p1m)}`).join(' · ') + ' KD per 1M' + (T.loss.length ? ` — ⚠ at a loss: ${T.loss.map((x) => x.c).join(', ')}` : ''), push);
  return true;
}
// 🔔 how far the inter-bank rate moved since the corporate prices were last saved (per currency, in %)
function movedOf(cfg, m, h) {
  const last = (h || [])[0]; if (!last || !last.rows) return [];
  const pct = +cfg.alertPct > 0 ? +cfg.alertPct : 0.5, on = new Set((cfg.cur || []).filter((x) => x.on !== false).map((x) => x.c)), out = [];
  for (const r of last.rows) { if (r.c === 'USD' || !on.has(r.c) || !(r.ibr > 0)) continue; const n = ibrNow(m, r.c); if (n.src !== 'live' || !(n.v > 0)) continue;
    const d = (n.v - r.ibr) / r.ibr * 100; if (Math.abs(d) >= pct) out.push({ c: r.c, was: r.ibr, now: r6(n.v), pct: Math.round(d * 100) / 100 }); }
  return out.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
}
// the minute timer: at most every 5 min, per company; an alert per currency at most every 3 hours (shown on the admins' phones)
export async function corpTick(env, push) {
  const now = Date.now(), last = +(await kvGet(env, 'x:corp:tick')) || 0; if (now - last < 5 * 60e3) return;
  await kvPut(env, 'x:corp:tick', String(now)).run();
  const { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'x:corp:1%' OR k LIKE 'x:corp:2%' OR k LIKE 'x:corp:3%' OR k LIKE 'x:corp:4%' OR k LIKE 'x:corp:5%' OR k LIKE 'x:corp:6%' OR k LIKE 'x:corp:7%' OR k LIKE 'x:corp:8%' OR k LIKE 'x:corp:9%'").all();
  for (const row of results || []) {
    const co = row.k.slice(7); if (!/^\d{1,12}$/.test(co)) continue;
    // ⏰ quotes still waiting for the company's answer that end within 15 minutes: one phone alert each
    try { const qk = `x:corp:q:${co}`, QL = P(await kvGet(env, qk), []), soon = QL.filter((q) => q.st === 'sent' && !q.warn && (!q.g || q.id === q.g) && q.until && Date.parse(q.until) - now > 0 && Date.parse(q.until) - now <= 15 * 60e3);
      if (soon.length) { for (const q of soon) for (const y of q.g ? QL.filter((z) => z.g === q.g) : [q]) y.warn = new Date(now).toISOString(); await kvPut(env, qk, QL).run();
        await corpNotify(env, co, '⏰ Quotation ending soon', soon.slice(0, 4).map((q) => `${q.company || '—'} · ${q.c}${q.g ? ' +' : ''} ${(+q.amt).toLocaleString('en-US')} · ends ${kwTime(q.until)} · by ${q.by}`).join(' | ') + ' — follow up with the company', push); } } catch (e) {}
    // 🎯 a company's target rate reached: phone alert + a quote request in Corporate Rate Post
    try { const tk = `x:corp:tg:${co}`, TG = P(await kvGet(env, tk), []), on = TG.filter((x) => x.st === 'on');
      if (on.length) { const cf0 = await load(env, co), m0 = await market(env, co), RW = rowsOf(cf0, m0), CO = await corpCos0(env, co), hit = [];
        for (const x of on) { const c0 = CO.find((y) => y.id === x.cid); if (!c0) continue; const r = RW.find((y) => y.c === x.c && y.on !== false && y.sell > 0); if (!r) continue;
          const sell = r6(r.sell - (c0.d || 0) / 1000); if (sell <= x.rate) { x.st = 'hit'; x.hitAt = new Date(now).toISOString(); x.now = sell; hit.push(x); } }
        if (hit.length) { await kvPut(env, tk, TG).run(); const qk = `x:corp:qr:${co}`, RQ = P(await kvGet(env, qk), []);
          for (const x of hit) RQ.unshift({ id: 'r' + now.toString(36) + x.id.slice(-3), at: x.hitAt, cid: x.cid, company: x.company, c: x.c, amt: x.amt || 0, side: 'sell', note: `🎯 Target rate reached: ${x.c} ${x.rate} (now ${x.now})`, st: 'new', tg: x.id });
          await kvPut(env, qk, RQ.slice(0, 300)).run();
          await corpNotify(env, co, '🎯 Target rate reached', hit.slice(0, 4).map((x) => `${x.company} · ${x.c} target ${x.rate} · now ${x.now}`).join(' | ') + ' — open Corporate Rate Post', push); } } } catch (e){}
    // 🔴 a price that now loses money (profit = cost − price): one phone alert per currency every 6 hours, never blocks saving
    try { const cfL = await load(env, co), mL = await market(env, co), lk = `x:corp:loss:${co}`, LS = P(await kvGet(env, lk), {}), bad = lossOf(cfL, mL), fresh = bad.filter((x) => now - (LS[x.c] || 0) >= 6 * 3600e3);
      if (fresh.length) { for (const x of fresh) LS[x.c] = now; for (const c of Object.keys(LS)) if (!bad.some((x) => x.c === c)) delete LS[c]; await kvPut(env, lk, LS).run();
        await corpNotify(env, co, '🔴 Corporate price at a loss', fresh.slice(0, 5).map((x) => `${x.c} 1000 = ${x.price} vs cost ${x.cost} (${x.p1m} per 1M)`).join(' · ') + ' — open Corporate Internal List', push); } } catch (e) {}
    try { await corpNightly(env, co, push); } catch (e) {}
    const cfg = await load(env, co); if (cfg.alertOff) continue;
    const m = await market(env, co), h = P(await kvGet(env, `x:corp:h:${co}`), []), mv = movedOf(cfg, m, h); if (!mv.length) continue;
    const k = `x:corp:alert:${co}`, st = P(await kvGet(env, k), { sent: {} }); st.sent = st.sent || {};
    const fresh = mv.filter((x) => now - (st.sent[x.c] || 0) >= 3 * 3600e3); if (!fresh.length) continue;
    for (const x of fresh) st.sent[x.c] = now;
    const kw = new Date(Date.parse(h[0].at || 0) + 3 * 3600e3), hm = `${String(kw.getUTCHours()).padStart(2, '0')}:${String(kw.getUTCMinutes()).padStart(2, '0')}`;
    st.last = { id: 'c' + now, at: new Date(now).toISOString(), t: '🏢 Corporate cost moved', b: mv.slice(0, 5).map((x) => `${x.c} ${x.pct > 0 ? '+' : ''}${x.pct}%`).join(' · ') + ` since the prices saved at ${hm} — update Corporate Cost Rate` };
    await kvPut(env, k, st).run(); if (push) await push(co).catch(() => {});
  }
}
export async function corpAlert(env, co) { const st = P(await kvGet(env, `x:corp:alert:${co}`), {}); return st.last && Date.now() - Date.parse(st.last.at) < 3 * 3600e3 ? st.last : null; }
export async function load(env, co) {
  const c = P(await kvGet(env, `x:corp:${co}`), null);
  if (c && Array.isArray(c.cur)) return c;
  return { usdIb: null, usdCbk: null, base: 'ib', dec: 6, cur: DEF.map((x) => ({ c: x, ms: 0, mb: 0, on: true })), at: null, by: null };
}
// 💡 a hand price kept the profit it had when it was saved: suggest cost now − (cost then − price), only when it moved ≥ 0.0001 KWD per 1000
function sugOf(rows, cfg, h) {
  const base = cfg.base === 'cbk' ? 'cbk' : 'ib';
  return rows.map((r) => { if (!r.sellHand || !(r.cost > 0) || !Array.isArray(h)) return r;
    let then = null, at = null; for (const s of h) { const x = (s.rows || []).find((y) => y.c === r.c); if (!x || !(x.sell > 0)) continue; if (Math.abs(x.sell - r.sell) > 1e-9) break; if (x[base] > 0) { then = x[base]; at = s.at; } }
    if (!then) return r; const sug = r6(r.cost - (then - r.sell)); return Math.abs(sug - r.sell) * 1000 >= 0.0001 ? { ...r, sug, sugAt: at, sugThen: r6(then) } : r; });
}
function view(cfg, m, me, h) {
  const rows = rowsOf(cfg, m), cost = canCost(me);
  const strip = (r) => ({ c: r.c, name: r.name, sell: r.sell, buy: r.buy, on: r.on, note: r.note, sellHand: r.sellHand, buyHand: r.buyHand });
  return { usdIb: cost ? num(cfg.usdIb) : undefined, usdCbk: cost ? num(cfg.usdCbk) : undefined, cbkUsd: m.F.USD || null, cbkDate: m.cbkDate, liveAt: m.liveAt,
    base: cfg.base === 'cbk' ? 'cbk' : 'ib', dec: [3, 4, 5, 6].includes(+cfg.dec) ? +cfg.dec : 6, at: cfg.at, by: cfg.by,
    rows: cost ? sugOf(rows, cfg, h) : rows.map(strip), moved: cost && h ? movedOf(cfg, m, h) : undefined, alertPct: +cfg.alertPct > 0 ? +cfg.alertPct : 0.5, alertOff: !!cfg.alertOff, canCost: cost, canEdit: canEdit(me) || cost, canQuote: canQuote(me), all: cost ? Object.keys(m.F).sort().map((k) => [k, m.N[k]]) : undefined };
}
// 📜 change log: what changed in the corporate prices (and company settings), who and when — kv x:corp:log:<co>, newest first, 500 kept
const fv = (v) => (v == null || v === '' ? '—' : String(v));
function diffCfg(a, z) {
  const L = [];
  if (num(a.usdIb) !== num(z.usdIb)) L.push(`USD inter-bank: ${fv(a.usdIb)} → ${fv(z.usdIb)}`);
  if ((num(a.usdCbk) || null) !== (num(z.usdCbk) || null)) L.push(`USD CBK: ${fv(a.usdCbk)} → ${fv(z.usdCbk)}`);
  if ((a.base || 'ib') !== (z.base || 'ib')) L.push(`Cost used: ${a.base === 'cbk' ? 'CBK' : 'Inter-bank'} → ${z.base === 'cbk' ? 'CBK' : 'Inter-bank'}`);
  const A = new Map((a.cur || []).map((x) => [x.c, x])), Z = new Map((z.cur || []).map((x) => [x.c, x]));
  for (const [c] of Z) if (!A.has(c)) L.push(`${c}: added`);
  for (const [c] of A) if (!Z.has(c)) L.push(`${c}: removed`);
  for (const [c, y] of Z) { const x = A.get(c); if (!x) continue;
    if ((num(x.ibr) ?? null) !== (num(y.ibr) ?? null)) L.push(`${c} IBR: ${fv(x.ibr)} → ${fv(y.ibr)}`);
    if ((num(x.ms) || 0) !== (num(y.ms) || 0)) L.push(`${c} sell margin: ${fv(num(x.ms) || 0)} → ${fv(num(y.ms) || 0)} fils`);
    if ((num(x.mb) || 0) !== (num(y.mb) || 0)) L.push(`${c} buy margin: ${fv(num(x.mb) || 0)} → ${fv(num(y.mb) || 0)} fils`);
    if ((x.on !== false) !== (y.on !== false)) L.push(`${c}: ${y.on !== false ? 'active' : 'stopped'}`);
    for (const k of ['sell', 'buy']) if ((num(x[k]) ?? null) !== (num(y[k]) ?? null)) L.push(`${c} ${k.toUpperCase()} by hand: ${fv(x[k])} → ${y[k] == null ? 'cost + margin' : fv(y[k])}`); }
  return L;
}
// 🗄 quotes past the newest 400 are kept per year (x:corp:qa:<co>:<year>) so yearly reports have every quote
async function qArchive(env, co, old) {
  if (!old.length) return; const by = {}; for (const q of old) (by[kwMonth(q.at).slice(0, 4)] = by[kwMonth(q.at).slice(0, 4)] || []).push(q);
  for (const [y, L] of Object.entries(by)) { const k = `x:corp:qa:${co}:${y}`, A = P(await kvGet(env, k), []), ids = new Set(A.map((q) => q.id)); await kvPut(env, k, [...L.filter((q) => !ids.has(q.id)), ...A].slice(0, 20000)).run(); }
}
// ⚙ quotation settings: manager approval below pct % of the currency's set margin, payment details for the deal confirmation
export const qSetOf = async (env, co) => ({ pct: 50, pay: '', ...P(await kvGet(env, `x:corp:qset:${co}`), {}) });
// 💳 payment of an accepted deal: due → paid → done (transferred); late = still due a day after it was accepted
export const payOf = (q) => (q.st !== 'accepted' ? null : (q.pay && q.pay.st) || 'due');
export const isLate = (q) => payOf(q) === 'due' && Date.parse(q.stAt || q.at) < Date.now() - 864e5;
// 📋 one line per authorized company (companies board and the Customer Care card)
async function ovRows(env, co) {
  const cos = await corpCos(env, co), IX = P(await kvGet(env, `x:corp:regs:${co}`), []), Q = qOut(P(await kvGet(env, `x:corp:q:${co}`), [])), RQ = P(await kvGet(env, `x:corp:qr:${co}`), []), mo = kwMonth(new Date().toISOString()), soon = Date.now() + 30 * 864e5;
  return cos.map((c) => { const ix = IX.find((x) => x.id === c.id) || {}, mine = Q.filter((q) => q.cid === c.id), A = mine.filter((q) => q.st === 'accepted'), last = mine[0] ? mine[0].at : null;
    const exp = (ix.exps || []).filter((e) => Date.parse(e[1]) < soon).length, since = last ? Date.parse(last) : ix.rev ? Date.parse(ix.rev) - 365 * 864e5 : 0;
    return { id: c.id, name: c.name, risk: c.risk, d: c.d, lim: c.lim, used: c.used, month: Math.round(A.filter((q) => kwMonth(q.stAt || q.at) === mo).reduce((s, q) => s + (+q.kwd || 0), 0) * 1000) / 1000,
      unpaid: Math.round(A.filter((q) => payOf(q) === 'due').reduce((s, q) => s + (+q.kwd || 0), 0) * 1000) / 1000, late: A.filter(isLate).length, open: mine.filter((q) => q.st === 'sent' || q.st === 'hold').length,
      reqs: RQ.filter((r) => r.cid === c.id && r.st === 'new').length, exp, idle: since ? Math.floor((Date.now() - since) / 864e5) : 0, hit: ix.hit || 0, review: !!(ix.review || (ix.rev && Date.parse(ix.rev) < soon)), last }; });
}
// 📞 last 8 digits of every phone of an authorized company (contacts + the registration's mobile), kept 10 minutes
async function phoneIndex(env, co) {
  const k = `x:corp:phx:${co}`, old = P(await kvGet(env, k), null); if (old && Date.now() - old.at < 10 * 60e3) return old.m;
  const m = {}, add = (p, id, who) => { const d = String(p || '').replace(/\D/g, ''); if (d.length >= 8 && !m[d.slice(-8)]) m[d.slice(-8)] = { id, who }; };
  const CT = P(await kvGet(env, `x:corp:ct:${co}`), {});
  for (const c of await corpCos0(env, co)) { for (const x of CT[c.id] || []) add(x.mob, c.id, x.n); const r = P(await kvGet(env, `x:corp:reg:${co}:${c.id}`), {}); add((r.info || {}).mob, c.id, ''); add((r.info || {}).phone, c.id, ''); for (const x of (r.own || {}).people || []) add(x.mob, c.id, x.name); for (const x of r.reps || []) add(x.mob, c.id, x.name); }
  await kvPut(env, k, { at: Date.now(), m }).run(); return m;
}
// 🎯 target rates: kv x:corp:tg:<co> = [{ id, cid, company, c, rate, amt, at, st: 'on'|'hit', hitAt, now }]
const tgOf = async (env, co) => P(await kvGet(env, `x:corp:tg:${co}`), []);
// 🧾 payment receipt of an accepted deal (one per deal or deal group): kv x:corp:rc:<co>:<g|id>
const RC_MAX = 1400000;
// 🏦 beneficiary accounts of each company: kv x:corp:bn:<co> = { cid: [{ id, n, bank, iban, swift, country, cur }] }
const S3 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const bnClean = (x) => ({ id: /^b[a-z0-9]{4,14}$/.test(x.id || '') ? x.id : 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), n: S3(x.n, 100), bank: S3(x.bank, 100), iban: S3(x.iban, 40).replace(/\s+/g, '').toUpperCase(), swift: S3(x.swift, 11).toUpperCase(), country: S3(x.country, 50), cur: S3(x.cur, 3).toUpperCase() });
const bnOf = async (env, co, cid) => P(await kvGet(env, `x:corp:bn:${co}`), {})[cid] || [];
async function bnSave(env, co, cid, L) { const k = `x:corp:bn:${co}`, M = P(await kvGet(env, k), {}); if (L.length) M[cid] = L; else delete M[cid]; await kvPut(env, k, M).run(); }
// 📄 the accepted deals of one company in one month (newest list + the year archive)
async function monthDeals(env, co, cid, m) {
  const seen = new Set(), y = m.slice(0, 4);
  return qOut([...P(await kvGet(env, `x:corp:q:${co}`), []), ...P(await kvGet(env, `x:corp:qa:${co}:${y}`), [])]).filter((q) => q.cid === cid && q.st === 'accepted' && kwMonth(q.stAt || q.at) === m && !seen.has(q.id) && seen.add(q.id)).sort((a, b) => (a.at < b.at ? -1 : 1))
    .map((q) => ({ id: q.id, g: q.g, at: q.at, stAt: q.stAt, c: q.c, side: q.side, amt: q.amt, rate: q.rate, kwd: q.kwd, pay: payOf(q), bn: q.bn ? q.bn.n : '' }));
}
export async function corpLog(env, co, who, lines) { if (!lines || !lines.length) return; const k = `x:corp:log:${co}`, L = P(await kvGet(env, k), []); L.unshift({ at: new Date().toISOString(), by: who, lines: lines.slice(0, 60) }); await kvPut(env, k, L.slice(0, 500)).run(); }
async function snap(env, co, cfg, m, me, what) {
  const k = `x:corp:h:${co}`, h = P(await kvGet(env, k), []);
  h.unshift({ at: cfg.at, by: me.name || me.u, what, usdIb: num(cfg.usdIb), usdCbk: num(cfg.usdCbk) || m.F.USD || null,
    rows: rowsOf(cfg, m).map((r) => ({ c: r.c, ibr: r.ibr, ib: r.ib, cbk: r.cbk, buy: r.buy, sell: r.sell, on: r.on })) });
  return kvPut(env, k, h.slice(0, 300));
}

export async function corpApi(req, env, me, url, push = async () => {}) {
  me.kxc = await corpRights(env, me);
  const co = me.co;
  // Settings → Corporate: the admin sets the rights of each role
  if (url.searchParams.get('v') === 'roles' || req.method === 'POST' && url.searchParams.get('roles') === '1') {
    if (!me.admin) return J({ error: 'Only the admin sets the roles' }, 403);
    const roles = P(await kvGet(env, `co:${co}:roles`), []).map((r) => ({ id: String(r.id), name: String(r.name || r.id) }));
    if (req.method === 'POST') {
      const b = await req.json().catch(() => ({})), ids = new Set(roles.map((r) => r.id)), set = {};
      for (const [id, v] of Object.entries(b.set || {})) if (ids.has(id) && v && typeof v === 'object') set[id] = Object.fromEntries(RIGHTS.map((k) => [k, !!v[k]]));
      await kvPut(env, `x:corp:roles:${co}`, set).run();
    }
    const set = P(await kvGet(env, `x:corp:roles:${co}`), {});
    return J({ roles, set, rights: RIGHTS });
  }
  if (!canSee(me) && !canPost(me)) return J({ error: 'No permission' }, 403);
  const m = await market(env, co);
  if (req.method === 'GET') {
    const v = url.searchParams.get('v');
    if (v === 'hist') { const h = P(await kvGet(env, `x:corp:h:${co}`), []); return J({ hist: canCost(me) ? h : h.map((s) => ({ at: s.at, by: s.by, what: s.what, rows: s.rows.map((r) => ({ c: r.c, buy: r.buy, sell: r.sell, on: r.on })) })) }); }
    if (v === 'quotes') { const Q = qOut(P(await kvGet(env, `x:corp:q:${co}`), [])); return J({ quotes: canCost(me) ? Q : Q.map(({ cost, ...q }) => q), cos: await corpCos(env, co), canCost: canCost(me), qset: await qSetOf(env, co), benes: P(await kvGet(env, `x:corp:bn:${co}`), {}), me: me.name || me.u, reqs: P(await kvGet(env, `x:corp:qr:${co}`), []).slice(0, 60) }); }
    if (v === 'logo') return J({ logo: m.logo });
    if (v === 'stamp') { const s = P(await kvGet(env, `x:corp:stamp:${co}`), {}); return J({ stamp: s.stamp || '', sign: s.sign || '', name: s.name || '', canSet: canCost(me) }); }
    if (v === 'log') { if (!canCost(me)) return J({ error: 'No permission' }, 403); return J({ log: P(await kvGet(env, `x:corp:log:${co}`), []) }); }
    if (v === 'rcpt') { if (!canQuote(me)) return J({ error: 'No permission' }, 403); const f = P(await kvGet(env, `x:corp:rc:${co}:${String(url.searchParams.get('id') || '').replace(/[^a-z0-9]/gi, '')}`), null); return f ? J(f) : J({ error: 'Not found' }, 404); }
    if (v === 'stmt') { const cid = String(url.searchParams.get('cid') || ''), mm = String(url.searchParams.get('m') || ''); if (!/^\d{4}-\d{2}$/.test(mm)) return J({ error: 'Pick a month' }, 400);
      const c = (await corpCos(env, co)).find((x) => x.id === cid); if (!c) return J({ error: 'Not an authorized company' }, 404); return J({ c, m: mm, deals: await monthDeals(env, co, cid, mm), payTxt: (await qSetOf(env, co)).pay }); }
    if (v === 'bycontact') { if (!canQuote(me) && !(me.kxc && me.kxc.reg)) return J({ error: 'No permission' }, 403);
      const tail = String(url.searchParams.get('p') || '').replace(/\D/g, '').slice(-8); if (tail.length < 8) return J({ hit: null });
      const PX = await phoneIndex(env, co), hit = PX[tail]; if (!hit) return J({ hit: null });
      const row = (await ovRows(env, co)).find((x) => x.id === hit.id); return J({ hit: row ? { ...row, who: hit.who || '' } : null }); }
    if (v === 'overview') { if (!canQuote(me) && !(me.kxc && me.kxc.reg)) return J({ error: 'No permission' }, 403); return J({ rows: await ovRows(env, co), month: kwMonth(new Date().toISOString()) }); }
    if (v === 'year') { const cid = String(url.searchParams.get('cid') || ''), y = String(url.searchParams.get('y') || '').slice(0, 4); if (!/^\d{4}$/.test(y)) return J({ error: 'Pick a year' }, 400);
      const c = (await corpCos(env, co)).find((x) => x.id === cid); if (!c) return J({ error: 'Not an authorized company' }, 404);
      const seen = new Set(), Q = [...P(await kvGet(env, `x:corp:q:${co}`), []), ...P(await kvGet(env, `x:corp:qa:${co}:${y}`), [])].filter((q) => q.cid === cid && kwMonth(q.at).startsWith(y) && !seen.has(q.id) && seen.add(q.id));
      const out = qOut(Q).sort((a, b) => (a.at < b.at ? 1 : -1)).map((q) => { const p = q.cost != null ? (q.side === 'buy' ? q.cost - q.rate : q.rate - q.cost) * q.amt : null; const { cost, ...r } = q; return canCost(me) ? { ...r, p } : r; });
      return J({ c, y, quotes: out, profit: canCost(me) }); }
    if (v === 'company') { const cid = String(url.searchParams.get('cid') || ''), cos = await corpCos(env, co), c = cos.find((x) => x.id === cid); if (!c) return J({ error: 'Not an authorized company' }, 404);
      const Q = qOut(P(await kvGet(env, `x:corp:q:${co}`), [])).filter((q) => q.cid === cid), A = Q.filter((q) => q.st === 'accepted'), pf = (q) => (q.cost != null ? (q.side === 'buy' ? q.cost - q.rate : q.rate - q.cost) * q.amt : 0);
      const months = {}; for (const q of A) { const k = kwMonth(q.at), o = (months[k] = months[k] || { kwd: 0, n: 0, p: 0 }); o.kwd += +q.kwd || 0; o.n++; o.p += pf(q); }
      const cur = {}; for (const q of A) cur[q.c] = (cur[q.c] || 0) + (+q.kwd || 0);
      const ql = P(await kvGet(env, `x:corp:ql:${co}`), {})[cid];
      return J({ c, quotes: canCost(me) ? Q.slice(0, 60) : Q.slice(0, 60).map(({ cost, ...q }) => q), n: Q.length, acc: A.length, kwd: Math.round(A.reduce((s, q) => s + (+q.kwd || 0), 0) * 1000) / 1000, profit: canCost(me) ? Math.round(A.reduce((s, q) => s + pf(q), 0) * 1000) / 1000 : undefined,
        last: A[0] ? A[0].at : null, months: Object.entries(months).sort().reverse().slice(0, 12).map(([m, o]) => ({ m, ...o, kwd: Math.round(o.kwd * 1000) / 1000, p: canCost(me) ? Math.round(o.p * 1000) / 1000 : undefined })), cur: Object.entries(cur).sort((a, b) => b[1] - a[1]).slice(0, 6),
        unpaid: Math.round(A.filter((q) => payOf(q) === 'due').reduce((s, q) => s + (+q.kwd || 0), 0) * 1000) / 1000, late: A.filter(isLate).length, dues: A.filter((q) => payOf(q) === 'due').map((q) => ({ id: q.id, g: q.g, c: q.c, amt: q.amt, kwd: q.kwd, stAt: q.stAt || q.at, rc: !!(q.pay && q.pay.rc) })), targets: (await tgOf(env, co)).filter((x) => x.cid === cid), payTxt: (await qSetOf(env, co)).pay, benes: await bnOf(env, co, cid), contacts: P(await kvGet(env, `x:corp:ct:${co}`), {})[cid] || [], reqs: P(await kvGet(env, `x:corp:qr:${co}`), []).filter((r) => r.cid === cid).slice(0, 20), link: ql ? `${url.origin}/q/${ql}` : '', canLim: canCost(me) || !!(me.kxc && me.kxc.reg), canQuote: canQuote(me) }); }
    const cfg0 = await load(env, co), h = P(await kvGet(env, `x:corp:h:${co}`), []), out = view(cfg0, m, me, h);
    // the prices before the last save, for the ▲ ▼ marks
    const before = h.find((s) => s.at && cfg0.at && s.at < cfg0.at);
    out.prev = before ? Object.fromEntries(before.rows.map((r) => [r.c, { sell: r.sell, buy: r.buy }])) : {}; out.prevAt = before ? before.at : null;
    return J(out);
  }
  const b = await req.json().catch(() => ({})), cfg = await load(env, co), at = new Date().toISOString(), cfg0 = JSON.parse(JSON.stringify(cfg));
  const logCfg = () => corpLog(env, co, me.name || me.u, diffCfg(cfg0, cfg));
  if (b.act === 'alert') { if (!canCost(me)) return J({ error: 'No permission' }, 403); const p = Math.round((+b.pct || 0) * 100) / 100; cfg.alertPct = p >= 0.05 && p <= 10 ? p : 0.5; cfg.alertOff = !!b.off; await kvPut(env, `x:corp:${co}`, cfg).run(); return J(view(cfg, m, me, P(await kvGet(env, `x:corp:h:${co}`), []))); }
  if (b.act === 'cost') {
    if (!canCost(me)) return J({ error: 'Only who may open Rate Cost calculation can change the corporate costs' }, 403);
    // two USD rates, one for each half of the page: inter bank (typed) and CBK (typed, or today's CBK rate when left empty)
    const base = b.base === 'cbk' ? 'cbk' : 'ib', usdIb = num(b.usdIb), usdCbk = num(b.usdCbk) || null;
    if (!(usdIb > 0.1 && usdIb < 1)) return J({ error: 'Type the USD inter-bank rate (KWD for 1 USD), e.g. 0.313800' }, 400);
    if (usdCbk != null && !(usdCbk > 0.1 && usdCbk < 1)) return J({ error: 'Check the USD CBK rate (KWD for 1 USD), e.g. 0.310350' }, 400);
    const old = new Map(cfg.cur.map((x) => [x.c, x])), seen = new Set(), cur = [];
    for (const x of Array.isArray(b.cur) ? b.cur.slice(0, 40) : []) {
      const c = String(x.c || '').toUpperCase(); if (!/^[A-Z]{3}$/.test(c) || seen.has(c)) continue; seen.add(c);
      // ibrC: the CBK half's own cross rate when it was changed by hand (else the CBK half uses the same IBR)
      const o = old.get(c) || {}, ibr = c === 'USD' ? null : num(x.ibr), ibrC = c === 'USD' ? null : num(x.ibrC);
      if (ibr != null && !(ibr > 0)) return J({ error: c + ': IBR must be more than 0' }, 400);
      if (ibrC != null && !(ibrC > 0)) return J({ error: c + ': CBK cross rate must be more than 0' }, 400);
      const ms = num(x.ms) || 0, mb = num(x.mb) || 0; if (Math.abs(ms) > 500 || Math.abs(mb) > 500) return J({ error: c + ': margin looks too big (it is in fils for 1 unit)' }, 400);
      cur.push({ c, ibr, ibrC, ms, mb, on: o.on !== false, note: o.note || '', sell: o.sell ?? null, buy: o.buy ?? null });
    }
    if (!cur.length) return J({ error: 'Add at least one currency' }, 400);
    Object.assign(cfg, { usdIb, usdCbk, base, dec: [3, 4, 5, 6].includes(+b.dec) ? +b.dec : 6, cur, at, by: me.name || me.u });
    await env.DB.batch([kvPut(env, `x:corp:${co}`, cfg), await snap(env, co, cfg, m, me, 'cost')]); await logCfg();
    return J(view(cfg, m, me, P(await kvGet(env, `x:corp:h:${co}`), [])));
  }
  if (b.act === 'base') {
    // which cost the corporate list uses: inter bank or CBK (profit and the default prices follow it)
    if (!canCost(me)) return J({ error: 'Only who may open Rate Cost calculation can change it' }, 403);
    cfg.base = b.base === 'cbk' ? 'cbk' : 'ib'; cfg.at = at; cfg.by = me.name || me.u;
    await env.DB.batch([kvPut(env, `x:corp:${co}`, cfg), await snap(env, co, cfg, m, me, 'base')]); await logCfg();
    return J(view(cfg, m, me, P(await kvGet(env, `x:corp:h:${co}`), [])));
  }
  if (b.act === 'list') {
    if (!canEdit(me) && !canCost(me)) return J({ error: 'No permission to edit the corporate list' }, 403);
    const by = new Map((Array.isArray(b.cur) ? b.cur : []).map((x) => [String(x.c || '').toUpperCase(), x]));
    for (const x of cfg.cur) {
      const y = by.get(x.c); if (!y) continue;
      if ('on' in y) x.on = !!y.on;
      if ('note' in y) x.note = String(y.note || '').slice(0, 120);
      for (const k of ['sell', 'buy']) if (k in y) { const v = num(y[k]); if (v != null && !(v > 0)) return J({ error: x.c + ': price must be more than 0' }, 400); x[k] = v; }
    }
    // a hand price far from cost + margin is most likely a typing slip
    for (const r of rowsOf(cfg, m)) for (const k of ['sell', 'buy']) { const hand = r[k + 'Hand'], c = r[k + 'Cost']; if (hand && c && Math.abs(r[k] / c - 1) > 0.03 && !b.sure) return J({ ask: `${r.c} ${k.toUpperCase()} ${r[k]} is ${((r[k] / c - 1) * 100).toFixed(1)}% from cost + margin (${c}). Save anyway?` }, 409); }
    cfg.at = at; cfg.by = me.name || me.u;
    await env.DB.batch([kvPut(env, `x:corp:${co}`, cfg), await snap(env, co, cfg, m, me, 'list')]); await logCfg();
    return J(view(cfg, m, me, P(await kvGet(env, `x:corp:h:${co}`), [])));
  }
  if (b.act === 'order' || b.act === 'add' || b.act === 'del') {
    if (b.act === 'order' ? !canEdit(me) && !canCost(me) : !canCost(me)) return J({ error: 'No permission' }, 403);
    const c = String(b.c || '').toUpperCase();
    if (b.act === 'order') { const pos = new Map((Array.isArray(b.order) ? b.order : []).map((x, i) => [String(x).toUpperCase(), i])); cfg.cur.sort((a, z) => (pos.get(a.c) ?? 99) - (pos.get(z.c) ?? 99)); }
    if (b.act === 'add') { if (!/^[A-Z]{3}$/.test(c) || !m.F[c] && c !== 'USD') return J({ error: 'Pick a currency' }, 400); if (cfg.cur.some((x) => x.c === c)) return J({ error: c + ' is already in the list' }, 400); if (cfg.cur.length >= 40) return J({ error: 'The list is full' }, 400); cfg.cur.push({ c, ibr: null, ms: 0, mb: 0, on: true, note: '' }); }
    if (b.act === 'del') { if (c === 'USD') return J({ error: 'USD stays in the list' }, 400); cfg.cur = cfg.cur.filter((x) => x.c !== c); }
    cfg.at = at; cfg.by = me.name || me.u;
    await env.DB.batch([kvPut(env, `x:corp:${co}`, cfg), await snap(env, co, cfg, m, me, b.act === 'order' ? 'list' : 'cost')]); await logCfg();
    return J(view(cfg, m, me, P(await kvGet(env, `x:corp:h:${co}`), [])));
  }
  if (b.act === 'quote') {
    if (!canQuote(me)) return J({ error: 'No permission to make quotations' }, 403);
    // one quote, or several currencies in one quote (b.lines): each line is saved as its own quote with the same group id `g`
    const LN = Array.isArray(b.lines) && b.lines.length ? b.lines.slice(0, 12) : [{ c: b.c, amt: b.amt, side: b.side, rate: b.rate }];
    const cos = await corpCos(env, co), pick = cos.find((x) => x.id === b.cid) || cos.find((x) => x.name.toLowerCase() === String(b.company || '').trim().toLowerCase());
    const rows = rowsOf(cfg, m), mins = Math.min(24 * 60, Math.max(5, Math.round(+b.mins || 60))), until = new Date(Date.now() + mins * 6e4).toISOString();
    const base = Date.now().toString(36), made = [], TIERS = P(await kvGet(env, `x:corp:tier:${co}`), {});
    for (const [i, l] of LN.entries()) {
      const c = String(l.c || '').toUpperCase(), amt = num(l.amt), side = l.side === 'buy' ? 'buy' : 'sell', r = rows.find((x) => x.c === c);
      if (!r) return J({ error: 'Pick a currency' + (LN.length > 1 ? ` (line ${i + 1})` : '') }, 400);
      if (!(amt > 0 && amt < 1e10)) return J({ error: 'Type the amount' + (LN.length > 1 ? ` (${c})` : '') }, 400);
      const tf = tierFils(TIERS, c, amt), adj = (pick && pick.d ? (side === 'sell' ? -1 : 1) * pick.d / 1000 : 0) + (side === 'sell' ? -1 : 1) * tf / 1000, rate = num(l.rate) || (r[side] != null ? r6(r[side] + adj) : null);
      if (!(rate > 0)) return J({ error: 'No rate for ' + c }, 400);
      made.push({ id: 'q' + base + (LN.length > 1 ? String.fromCharCode(97 + i) : ''), at, by: me.name || me.u, company: pick ? pick.name : String(b.company || '').slice(0, 80), cid: pick ? pick.id : '', c, side, amt, rate, kwd: Math.round(amt * rate * 1000) / 1000, cost: r.cost, list: r[side], until, valid: kwTime(until), st: 'sent', re: String(b.re || '').slice(0, 20) || undefined, tier: (!num(l.rate) && tf) || undefined });
    }
    if (made.length > 1) for (const q of made) q.g = made[0].id;
    if (b.bn && pick) { const bn = (await bnOf(env, co, pick.id)).find((x) => x.id === b.bn); if (bn) for (const q of made) q.bn = bn; }
    // ✋ a margin under the set % of the currency's own margin waits for a manager (who may open Rate Cost); the lock starts when approved
    const qs = await qSetOf(env, co), low = [];
    if (!canCost(me) && qs.pct > 0) for (const q of made) { const cr = (cfg.cur || []).find((x) => x.c === q.c) || {}, set = (q.side === 'sell' ? +cr.ms : +cr.mb) || 0, mg = q.cost != null ? Math.round((q.side === 'sell' ? q.rate - q.cost : q.cost - q.rate) * 1e6) / 1e3 : null;
      if (mg != null && (mg < 0 || (set > 0 && mg < set * qs.pct / 100))) low.push(`${q.c} ${mg} fils (set ${set})`); }
    if (low.length) for (const q of made) { q.st = 'hold'; q.mins = mins; q.hold = low.join(' · '); }
    const k = `x:corp:q:${co}`, list = P(await kvGet(env, k), []);
    if (b.req) { const rk = `x:corp:qr:${co}`, RQ = P(await kvGet(env, rk), []), rq = RQ.find((x) => x.id === String(b.req).slice(0, 20)); for (const q of made) q.req = String(b.req).slice(0, 20); if (rq) { rq.st = 'quoted'; rq.qid = made[0].id; rq.stAt = at; rq.stBy = made[0].by; await kvPut(env, rk, RQ).run(); } }
    const sum = made.reduce((s, q) => s + q.kwd, 0), over = pick && pick.lim && pick.used + sum > pick.lim ? { lim: pick.lim, used: pick.used } : null;
    list.unshift(...made); await qArchive(env, co, list.slice(400)); await kvPut(env, k, list.slice(0, 400)).run();
    if (low.length) await corpNotify(env, co, '✋ Quotation needs approval', `${made[0].by} · ${made[0].company || '—'} · ${made.map((q) => `${q.c} ${(+q.amt).toLocaleString('en-US')} at ${q.rate}`).join(' + ')} · margin ${low.join(', ')}`, push);
    const qo = made.map((q) => ({ ...q, st: qState(q) }));
    return J({ ok: true, held: !!low.length, quote: qo[0], group: qo, quotes: qFor(me, list.slice(0, 400)), over, reqs: P(await kvGet(env, `x:corp:qr:${co}`), []).slice(0, 60) });
  }
  if (b.act === 'appr') { if (!canCost(me)) return J({ error: 'Only a manager (Rate Cost) approves' }, 403);
    const k = `x:corp:q:${co}`, list = P(await kvGet(env, k), []), q = list.find((x) => x.id === b.id); if (!q || q.st !== 'hold') return J({ error: 'Not waiting for approval' }, 409);
    if (q.by === (me.name || me.u)) return J({ error: 'Another person must approve' }, 409);
    const G = q.g ? list.filter((z) => z.g === q.g) : [q], ok = b.ok !== false, until = new Date(Date.now() + (+q.mins || 60) * 6e4).toISOString();
    for (const y of G) { y.appr = { ok, at, by: me.name || me.u }; if (ok) { y.st = 'sent'; y.until = until; y.valid = kwTime(until); } else { y.st = 'rejected'; y.stAt = at; y.stBy = (me.name || me.u) + ' (not approved)'; } }
    await kvPut(env, k, list).run(); await corpLog(env, co, me.name || me.u, [`${q.company || '—'}: quotation ${q.g || q.id} ${ok ? 'approved' : 'not approved'} (${q.hold})`]);
    return J({ ok: true, quotes: qFor(me, list) }); }
  if (b.act === 'pay') { if (!canQuote(me)) return J({ error: 'No permission' }, 403);
    const st = ['due', 'paid', 'done'].includes(b.st) ? b.st : ''; if (!st) return J({ error: 'Bad status' }, 400);
    const k = `x:corp:q:${co}`, list = P(await kvGet(env, k), []), q = list.find((x) => x.id === b.id); if (!q || q.st !== 'accepted') return J({ error: 'Only accepted deals' }, 409);
    for (const y of q.g ? list.filter((z) => z.g === q.g) : [q]) y.pay = { st, at, by: me.name || me.u, ref: String(b.ref || (y.pay || {}).ref || '').slice(0, 60), ...((y.pay || {}).rc ? { rc: y.pay.rc } : {}) };
    await kvPut(env, k, list).run(); return J({ ok: true, quotes: qFor(me, list) }); }
  // ✍ stamp + signature printed on the deal confirmation (PNG/JPEG, ≤ 400 KB each)
  if (b.act === 'stamp') { if (!canCost(me)) return J({ error: 'Only who may open Rate Cost' }, 403);
    const ok = (s) => s === '' || (typeof s === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s) && s.length < 560000);
    const k = `x:corp:stamp:${co}`, s = P(await kvGet(env, k), {});
    for (const f of ['stamp', 'sign']) if (b[f] !== undefined) { if (!ok(b[f])) return J({ error: 'Use a PNG or JPG picture under 400 KB' }, 400); s[f] = b[f]; }
    if (b.name !== undefined) s.name = String(b.name || '').slice(0, 80);
    await kvPut(env, k, s).run(); return J({ ok: true }); }
  if (b.act === 'qset') { if (!canCost(me)) return J({ error: 'Only who may open Rate Cost' }, 403);
    const o = { pct: Math.max(0, Math.min(100, Math.round(+b.pct || 0))), pay: String(b.pay || '').slice(0, 600) }; await kvPut(env, `x:corp:qset:${co}`, o).run();
    await corpLog(env, co, me.name || me.u, [`Quotation settings: approval below ${o.pct}% of the margin`]); return J({ ok: true, qset: o }); }
  if (b.act === 'benes') { if (!(canQuote(me) || (me.kxc && me.kxc.reg))) return J({ error: 'No permission' }, 403);
    const cc = (await corpCos0(env, co)).find((x) => x.id === String(b.cid)); if (!cc) return J({ error: 'Not an authorized company' }, 404);
    const L = (Array.isArray(b.list) ? b.list : []).slice(0, 30).map(bnClean).filter((x) => x.n && (x.iban || x.bank));
    await bnSave(env, co, cc.id, L); await corpLog(env, co, me.name || me.u, [`${cc.name}: beneficiaries saved (${L.length})`]); return J({ ok: true, benes: L }); }
  if (b.act === 'contacts') { if (!(canQuote(me) || (me.kxc && me.kxc.reg))) return J({ error: 'No permission' }, 403);
    const cc = (await corpCos0(env, co)).find((x) => x.id === String(b.cid)); if (!cc) return J({ error: 'Not an authorized company' }, 404);
    const S2 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
    const L = (Array.isArray(b.list) ? b.list : []).slice(0, 12).map((x) => ({ n: S2(x.n, 80), role: S2(x.role, 60), mob: S2(x.mob, 20).replace(/[^\d+]/g, ''), mail: S2(x.mail, 120), main: !!x.main })).filter((x) => x.n || x.mob || x.mail);
    if (L.some((x) => x.mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.mail))) return J({ error: 'Check the email' }, 400);
    if (L.length && !L.some((x) => x.main)) L[0].main = true;
    const k = `x:corp:ct:${co}`, M = P(await kvGet(env, k), {}); if (L.length) M[cc.id] = L; else delete M[cc.id]; await kvPut(env, k, M).run();
    await corpLog(env, co, me.name || me.u, [`${cc.name}: contacts saved (${L.length})`]); return J({ ok: true, contacts: L }); }
  if (b.act === 'lim') { if (!(canCost(me) || (me.kxc && me.kxc.reg))) return J({ error: 'No permission' }, 403);
    const k = `x:corp:lim:${co}`, L = P(await kvGet(env, k), {}), v = num(b.kwd); if (v > 0 && v < 1e9) L[String(b.cid)] = Math.round(v * 1000) / 1000; else delete L[String(b.cid)];
    await kvPut(env, k, L).run(); { const cc = (await corpCos0(env, co)).find((x) => x.id === String(b.cid)); await corpLog(env, co, me.name || me.u, [`${cc ? cc.name : b.cid}: monthly limit ${L[String(b.cid)] ? L[String(b.cid)].toLocaleString('en-US') + ' KWD' : 'from the KYC'}`]); }
    return J({ ok: true, cos: await corpCos(env, co) }); }
  if (b.act === 'rqst') { if (!canQuote(me)) return J({ error: 'No permission' }, 403);
    const k = `x:corp:qr:${co}`, RQ = P(await kvGet(env, k), []), rq = RQ.find((x) => x.id === b.id); if (!rq) return J({ error: 'Not found' }, 404);
    rq.st = b.st === 'new' ? 'new' : 'closed'; rq.stAt = at; rq.stBy = me.name || me.u; await kvPut(env, k, RQ).run(); return J({ ok: true, reqs: RQ.slice(0, 60) }); }
  // 🔗 the company's own rate link: today's rates at its price, ask for a quote, accept / reject a quote
  if (b.act === 'qlink') { if (!canQuote(me)) return J({ error: 'No permission' }, 403);
    const cos = await corpCos(env, co), c = cos.find((x) => x.id === b.cid); if (!c) return J({ error: 'Not an authorized company' }, 404);
    const k = `x:corp:ql:${co}`, L = P(await kvGet(env, k), {}), old = L[c.id];
    if (old) await env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:corp:qlt:${old}`).run();
    if (b.off) { delete L[c.id]; await kvPut(env, k, L).run(); await corpLog(env, co, me.name || me.u, [`${c.name}: rate link stopped`]); return J({ ok: true, link: '' }); }
    const tk = rTok(24); L[c.id] = tk; await env.DB.batch([kvPut(env, k, L), kvPut(env, `x:corp:qlt:${tk}`, `${co}:${c.id}`)]); await corpLog(env, co, me.name || me.u, [`${c.name}: ${old ? 'new rate link (the old one stopped)' : 'rate link made'}`]);
    return J({ ok: true, link: `${url.origin}/q/${tk}` }); }
  // ✓ the customer accepted / ✕ rejected (an expired quote can't be accepted: make a new one at the current rate)
  if (b.act === 'qst') {
    if (!canQuote(me)) return J({ error: 'No permission to make quotations' }, 403);
    const k = `x:corp:q:${co}`, list = P(await kvGet(env, k), []), q = list.find((x) => x.id === b.id); if (!q) return J({ error: 'Not found' }, 404);
    const st = ['accepted', 'rejected', 'sent'].includes(b.st) ? b.st : ''; if (!st) return J({ error: 'Bad status' }, 400);
    if (st === 'accepted' && qState(q) === 'expired') return J({ error: 'This quote has expired. Make a new one at the current rate.' }, 409);
    for (const y of q.g ? list.filter((z) => z.g === q.g) : [q]) { y.st = st; y.stAt = at; y.stBy = me.name || me.u; } await kvPut(env, k, list).run();
    return J({ ok: true, quotes: qFor(me, list) });
  }
  return J({ error: 'Unknown action' }, 400);
}

// 🌐 /q/<token>: the company's own page, no sign-in
async function pubOf(env, tok) {
  const v = /^[A-Za-z0-9]{24}$/.test(tok) ? await kvGet(env, `x:corp:qlt:${tok}`) : null; if (!v) return null;
  const [co, cid] = v.split(':'), c = (await corpCos(env, co)).find((x) => x.id === cid); if (!c) return null;
  if (P(await kvGet(env, `x:corp:ql:${co}`), {})[cid] !== tok) return null;
  return { co, cid, c };
}
export async function corpPubPage(env, tok, page, origin, brandOf) {
  const x = await pubOf(env, tok).catch(() => null), b = x ? await brandOf(env, x.co) : { name: 'KIECO Exchange' }, esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const title = x ? `${b.name} – Corporate rates · ${x.c.name}` : `${b.name} – Corporate rates`;
  return page.replace('<title>Corporate rates</title>', `<title>${esc(title)}</title><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc('👉 Today\'s transfer rates at your company price · ask for a quote')}"><meta property="og:image" content="${esc(origin)}/ms-logo.png"><meta name="kx-brand" content="${esc(b.name)}">`);
}
export async function corpPubApi(req, env, url, tok, push) {
  const x = await pubOf(env, tok); if (!x) return J({ error: 'This link has ended. Please ask us for a new one.' }, 404);
  const { co, cid, c } = x, cfg = await load(env, co), m = await market(env, co), adj = (c.d || 0) / 1000;
  const rates = rowsOf(cfg, m).filter((r) => r.on !== false && r.sell > 0).map((r) => ({ c: r.c, name: r.name, sell: r6(r.sell - adj) }));
  const mine = () => qOut(P(kvCache.q, [])).filter((q) => q.cid === cid && q.st !== 'hold').slice(0, 30).map((q) => ({ rc: q.pay && q.pay.rc ? q.pay.rc.at : '', pay: payOf(q), stAt: q.stAt, by: q.by, id: q.id, g: q.g, at: q.at, c: q.c, side: q.side, amt: q.amt, rate: q.rate, kwd: q.kwd, until: q.until, st: q.st }));
  const kvCache = { q: await kvGet(env, `x:corp:q:${co}`) };
  const reqs = () => P(kvCache.r, []).filter((r) => r.cid === cid).slice(0, 10).map((r) => ({ lines: r.lines, bn: r.bn ? r.bn.n : '', id: r.id, at: r.at, c: r.c, amt: r.amt, note: r.note, st: r.st, qid: r.qid || '' }));
  kvCache.r = await kvGet(env, `x:corp:qr:${co}`);
  const qs0 = await qSetOf(env, co);
  const BN = await bnOf(env, co, cid); let TG = await tgOf(env, co);
  const stats = async () => { const now = new Date(Date.now() + 3 * 3600e3), M = []; for (let i = 5; i >= 0; i--) M.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
    const ys = [...new Set(M.map((m) => m.slice(0, 4)))], seen = new Set(), A = [...P(kvCache.q, [])]; for (const y of ys) A.push(...P(await kvGet(env, `x:corp:qa:${co}:${y}`), []));
    const by = Object.fromEntries(M.map((m) => [m, { m, n: 0, kwd: 0 }])); for (const q of qOut(A)) { if (q.cid !== cid || q.st !== 'accepted' || seen.has(q.id)) continue; seen.add(q.id); const o = by[kwMonth(q.stAt || q.at)]; if (o) { o.n++; o.kwd += +q.kwd || 0; } }
    const c1 = (await corpCos(env, co)).find((x) => x.id === cid) || {}; return { months: M.map((m) => ({ ...by[m], kwd: Math.round(by[m].kwd * 1000) / 1000 })), lim: c1.lim || 0, used: Math.round((c1.used || 0) * 1000) / 1000 }; };
  const ST = await stats();
  const dueOf = () => { const D0 = qOut(P(kvCache.q, [])).filter((q) => q.cid === cid && payOf(q) === 'due'); return { n: D0.length, kwd: Math.round(D0.reduce((s, q) => s + (+q.kwd || 0), 0) * 1000) / 1000 }; };
  const out = () => J({ stats: ST, due: dueOf(), targets: TG.filter((x) => x.cid === cid).map((x) => ({ id: x.id, c: x.c, rate: x.rate, amt: x.amt, at: x.at, st: x.st, hitAt: x.hitAt, now: x.now })), benes: BN, payTxt: qs0.pay, company: c.name, at: cfg.at, dec: [3, 4, 5, 6].includes(+cfg.dec) ? +cfg.dec : 6, rates, quotes: mine(), reqs: reqs(), special: !!c.d });
  if (req.method === 'GET') { const mm = url.searchParams.get('m'); if (mm) { if (!/^\d{4}-\d{2}$/.test(mm)) return J({ error: 'Pick a month' }, 400); return J({ company: c.name, m: mm, deals: await monthDeals(env, co, cid, mm), payTxt: qs0.pay }); } return out(); }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({})), at = new Date().toISOString();
  if (b.act === 'req') {
    // one currency, or several (b.lines: [{ c, amt }], up to 8)
    const LN = (Array.isArray(b.lines) && b.lines.length ? b.lines.slice(0, 8) : [{ c: b.c, amt: b.amt }]).map((l) => ({ c: String(l.c || '').toUpperCase(), amt: num(l.amt) }));
    for (const l of LN) { if (!rates.some((r) => r.c === l.c)) return J({ error: 'Pick a currency' }, 400); if (!(l.amt > 0 && l.amt < 1e10)) return J({ error: 'Type the amount' + (LN.length > 1 ? ` (${l.c})` : '') }, 400); }
    const cc = LN[0].c, amt = LN[0].amt, bn = b.bn ? BN.find((x) => x.id === b.bn) : null;
    const RQ = P(kvCache.r, []); if (RQ.filter((r) => r.cid === cid && Date.now() - Date.parse(r.at) < 3600e3).length >= 10) return J({ error: 'Too many requests. Please wait a little.' }, 429);
    const r0 = { ...(LN.length > 1 ? { lines: LN } : {}), ...(bn ? { bn } : {}), id: 'r' + Date.now().toString(36), at, cid, company: c.name, c: cc, amt, side: 'sell', note: String(b.note || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200), st: 'new' };
    RQ.unshift(r0); kvCache.r = JSON.stringify(RQ.slice(0, 300)); await kvPut(env, `x:corp:qr:${co}`, kvCache.r).run();
    await corpNotify(env, co, '🏢 New quote request', `${c.name} · ${LN.map((l) => `${l.c} ${l.amt.toLocaleString('en-US')}`).join(' + ')} — open Corporate Rate Post`, push);
    return out();
  }
  if (b.act === 'target') { const cc = String(b.c || '').toUpperCase(), rt = num(b.rate), am = num(b.amt) || 0, r0 = rates.find((r) => r.c === cc); if (!r0) return J({ error: 'Pick a currency' }, 400);
    if (!(rt > 0 && rt < r0.sell && rt > r0.sell * 0.8)) return J({ error: 'The target must be lower than today\'s rate (and not more than 20% lower)' }, 400);
    if (TG.filter((x) => x.cid === cid && x.st === 'on').length >= 5) return J({ error: 'Up to 5 targets' }, 400);
    const x = { id: 't' + Date.now().toString(36), cid, company: c.name, c: cc, rate: r6(rt), amt: am > 0 && am < 1e10 ? am : 0, at, st: 'on' }; TG = [x, ...TG].slice(0, 300); await kvPut(env, `x:corp:tg:${co}`, TG).run();
    await corpNotify(env, co, '🎯 New target rate', `${c.name} · ${cc} at ${x.rate}${x.amt ? ' · ' + x.amt.toLocaleString('en-US') : ''} (today ${r0.sell})`, push); return out(); }
  if (b.act === 'targetdel') { const i = TG.findIndex((x) => x.id === b.id && x.cid === cid); if (i < 0) return J({ error: 'Not found' }, 404); TG.splice(i, 1); await kvPut(env, `x:corp:tg:${co}`, TG).run(); return out(); }
  if (b.act === 'rcpt') { const L = P(kvCache.q, []), q = L.find((y) => y.id === b.id && y.cid === cid); if (!q || payOf(q) !== 'due') return J({ error: 'This deal is not waiting for payment' }, 400);
    const ty = String(b.type || ''), data = String(b.data || ''); if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(ty)) return J({ error: 'Send a picture or a PDF' }, 400);
    if (!/^[A-Za-z0-9+/=]+$/.test(data) || data.length > RC_MAX) return J({ error: 'The file is too big (up to 1 MB)' }, 400);
    const gid = q.g || q.id, rc = { at, name: String(b.name || 'receipt').replace(/[^\w .\-\u0600-\u06FF]/g, '').slice(0, 80) || 'receipt', type: ty };
    await kvPut(env, `x:corp:rc:${co}:${gid}`, { ...rc, data }).run();
    for (const y of L.filter((z) => (z.g || z.id) === gid)) y.pay = { ...(y.pay || {}), st: 'due', rc };
    kvCache.q = JSON.stringify(L); await kvPut(env, `x:corp:q:${co}`, kvCache.q).run();
    await corpNotify(env, co, '🧾 Payment receipt uploaded', `${c.name} · ${q.c}${q.g ? ' +' : ''} ${(+q.amt).toLocaleString('en-US')} · ${(+q.kwd).toLocaleString('en-US', { minimumFractionDigits: 3 })} KWD — check it and mark Paid`, push); return out(); }
  if (b.act === 'bene') { const x = bnClean(b); if (!x.n || !(x.iban || x.bank)) return J({ error: 'Type the name and the bank or IBAN' }, 400); if (BN.length >= 30) return J({ error: 'Up to 30 accounts' }, 400);
    BN.push(x); await bnSave(env, co, cid, BN); await corpLog(env, co, c.name + ' (link)', [`${c.name}: beneficiary added from the link (${x.n})`]); return out(); }
  if (b.act === 'benedel') { const i = BN.findIndex((x) => x.id === b.id); if (i < 0) return J({ error: 'Not found' }, 404); const [x] = BN.splice(i, 1); await bnSave(env, co, cid, BN); await corpLog(env, co, c.name + ' (link)', [`${c.name}: beneficiary removed from the link (${x.n})`]); return out(); }
  if (b.act === 'qst') {
    const st = b.st === 'accepted' ? 'accepted' : b.st === 'rejected' ? 'rejected' : ''; if (!st) return J({ error: 'Bad answer' }, 400);
    const L = P(kvCache.q, []), q = L.find((y) => y.id === b.id && y.cid === cid); if (!q) return J({ error: 'Not found' }, 404);
    if (qState(q) !== 'sent') return J({ error: qState(q) === 'expired' ? 'This quote has expired. Please ask for a new one.' : 'This quote is already answered.' }, 409);
    const G = q.g ? L.filter((z) => z.g === q.g && z.cid === cid) : [q]; for (const y of G) { y.st = st; y.stAt = at; y.stBy = c.name + ' (link)'; } kvCache.q = JSON.stringify(L); await kvPut(env, `x:corp:q:${co}`, kvCache.q).run();
    await corpNotify(env, co, st === 'accepted' ? '✅ Quote accepted' : '✕ Quote rejected', `${c.name} · ${G.map((y) => `${y.c} ${(+y.amt).toLocaleString('en-US')} at ${y.rate}`).join(' + ')} = ${G.reduce((s, y) => s + (+y.kwd || 0), 0).toLocaleString('en-US')} KWD`, push);
    return out();
  }
  return J({ error: 'Unknown action' }, 400);
}
