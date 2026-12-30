// 🇰🇼 Markets › Kuwait: the interbank (live world market) rate of every currency against the dinar, next to our rate list and the CBK rate.
//   Reads world:cache:KWD (the same feed as the World page: q = live quotes with the previous close, usd = every currency per 1 USD),
//   cbk (the Central Bank list, fils per unit) and co:<co>:ratelist (read only). Nothing is written.
const P = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const DIRECT = { EUR: 'EURUSD=X', GBP: 'GBPUSD=X', AUD: 'AUDUSD=X', NZD: 'NZDUSD=X' };
const CRYPTO = /^(BTC|ETH|SOL|XRP|DOGE|USDT|USDC|BNB|ADA|TRX|DOT|LTC|SHIB|AVAX|LINK|MATIC|TON|XLM|BCH|UNI|ATOM|XMR|ETC|FIL|APT|ARB|OP|NEAR|ICP|HBAR|VET|ALGO|AAVE)$/;
const num = (x) => { const n = parseFloat(String(x == null ? '' : x).replace(/,/g, '')); return n > 0 ? n : null; };

export async function kwmktApi(req, env, me, refresh) {
  let w = P(await kvGet(env, 'world:cache:KWD'), {});
  if (refresh && (!w.at || Date.now() - Date.parse(w.at) > 90e3)) { try { await refresh(); w = P(await kvGet(env, 'world:cache:KWD'), {}) || w; } catch (e) {} }
  const q = w.q || {}, usd = w.usd || {}, cbk = P(await kvGet(env, 'cbk'), {}), rl = P(await kvGet(env, `co:${me.co}:ratelist`), {});
  // units of a currency per 1 USD, now and at the previous close (live quotes first)
  const per = (c, prev) => { if (c === 'USD') return 1; const dk = DIRECT[c]; if (dk && q[dk] && q[dk].p > 0) return 1 / (prev ? q[dk].pc || q[dk].p : q[dk].p);
    const x = q[c + '=X']; if (x && x.p > 0) return prev ? x.pc || x.p : x.p; const u = +usd[c]; return u > 0 ? u : null; };
  const kwd = per('KWD'), kwd0 = per('KWD', true); if (!kwd) return J({ error: 'Market prices are not ready yet. Open the World page once and try again.' }, 503);
  const F = {}, N = {}; for (const r of cbk.rows || []) if (r && r.code && r.fils > 0) { F[r.code] = +r.fils; N[r.code] = r.name || r.code; }
  const ours = {}; for (const x of rl.list || []) { const t = (x.tiers || []).find((y) => num(y.from)) || null; if (t) ours[x.cur] = { v: num(t.from), to: num(t.to), unit: t.unit === 'k1000' ? 'k1000' : 'fc', agent: t.agent || '', tiers: (x.tiers || []).length }; }
  const codes = [...new Set([...Object.keys(usd), ...Object.keys(ours), ...Object.keys(F), 'USD'])].filter((c) => /^[A-Z]{3}$/.test(c) && c !== 'KWD' && !CRYPTO.test(c));
  const rows = [];
  for (const c of codes) { const u = per(c); if (!u) continue; const u0 = per(c, true);
    const fc = u / kwd, fc0 = u0 && kwd0 ? u0 / kwd0 : null;            // units per 1 KWD
    const live = c === 'USD' ? !!q['KWD=X'] : !!(DIRECT[c] ? q[DIRECT[c]] : q[c + '=X']);
    const o = ours[c]; let margin = null, ib = null;
    if (o) { ib = o.unit === 'k1000' ? 1000 / fc : fc; margin = o.unit === 'k1000' ? ((o.v - ib) / ib) * 100 : ((ib - o.v) / ib) * 100; }
    if (!F[c] && !live && !o) continue;                                  // real currencies only: on the CBK list, a live quote, or in our rate list (drops crypto tokens)
    rows.push({ c, name: N[c] || '', fc, fils: 1000 / fc, chg: fc0 && live ? ((1 / fc - 1 / fc0) / (1 / fc0)) * 100 : null, live, cbk: F[c] || null, ours: o || null, ib, margin }); }
  rows.sort((a, b) => (b.ours ? 1 : 0) - (a.ours ? 1 : 0) || (b.live ? 1 : 0) - (a.live ? 1 : 0) || a.c.localeCompare(b.c));
  const kq = q['KWD=X'] || {};
  return J({ at: w.at || null, cbkDate: cbk.date || null, rlAt: rl.at || null, usdKwd: { p: kwd, pc: kwd0, hi: kq.hi || null, lo: kq.lo || null, live: !!q['KWD=X'] }, rows });
}
