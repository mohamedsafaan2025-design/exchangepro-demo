// 📊 Corporate desk (asked 27 Dec): open position per currency, large deals to review (AML), send today's price to every company
// (one WhatsApp button each — staff press it, nothing is sent by the system), company ranking for the month, price by amount
// (tiers), and the company's rating after a deal.
// kv x:corp:poslim:<co>        = { USD: 500000 }              most units either way before a phone alert
// kv x:corp:posal:<co>:<day>   = { USD: 1 }                   alerts already sent today
// kv x:corp:aml:<co>           = { kwd: 3000 }                a deal of this many KWD or more needs a review (0 = off)
// kv x:corp:amlok:<co>         = { <quote id>: { by, at, note } }
// kv x:corp:amlal:<co>         = [quote ids already alerted]
// kv x:corp:sp:<co>:<day>      = { <company id>: { at, by } } today's price sent to
// kv x:corp:tier:<co>          = { USD: [{ upTo, f }] }       (read by corp.js when a quote is made)
// kv x:corp:rt:<token>         = { co, qid, cid, company, by, at, done }
// kv x:corp:rate:<co>          = [{ at, qid, cid, company, by, s, note }] newest first, last 500
import { canCost, canSee, canPost, corpCos0, load, market, rowsOf } from './corp.js';

const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const P = (s, d) => { try { return JSON.parse(s) ?? d; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const kwDay = (ms = Date.now()) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
const kwMonth = (iso) => new Date(Date.parse(iso) + 3 * 3600e3).toISOString().slice(0, 7);
const r3 = (n) => Math.round(n * 1000) / 1000;
const accepted = (q) => q.st === 'accepted';
const dealDay = (q) => kwDay(Date.parse(q.stAt || q.at));
// profit of one deal, same rule as the rate list: cost − price (KWD), only for who may see costs
const profitOf = (q) => (q.cost != null && q.rate != null ? (q.cost - q.rate) * (+q.amt || 0) : null);

async function quotesOf(env, co, months) {
  const years = [...new Set(months.map((m) => m.slice(0, 4)))], seen = new Set(), out = [];
  const lists = [P(await kvGet(env, `x:corp:q:${co}`), [])]; for (const y of years) lists.push(P(await kvGet(env, `x:corp:qa:${co}:${y}`), []));
  for (const L of lists) for (const q of L) if (q && q.id && !seen.has(q.id)) { seen.add(q.id); out.push(q); }
  return out;
}
async function alertAdmins(env, co, t, b, push) {
  const k = `x:corp:alert:${co}`, st = P(await kvGet(env, k), { sent: {} });
  st.last = { id: 'd' + Date.now(), at: new Date().toISOString(), t, b }; await kvPut(env, k, st); if (push) await push(co).catch(() => {});
}
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 2, 1)); return d.toISOString().slice(0, 7); };
const waNum = (p) => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (d.length === 8) d = '965' + d; return d.length >= 10 ? d : ''; };

async function priceText(env, co, d) {
  const cfg = await load(env, co), rows = rowsOf(cfg, await market(env, co)).filter((r) => r.on && (r.sell > 0 || r.buy > 0)), f = (n) => (n == null ? '—' : (+n).toFixed(cfg.dec || 6).replace(/0+$/, '').replace(/\.$/, ''));
  const adj = (d || 0) / 1000;
  return rows.map((r) => `${r.c}: Sell ${f(r.sell != null ? r.sell - adj : null)} · Buy ${f(r.buy != null ? r.buy + adj : null)}`).join('\n');
}

export async function corpDeskApi(req, env, me, url, push) {
  const co = me.co, now = Date.now(), at = new Date(now).toISOString(), today = kwDay(), mo = today.slice(0, 7);
  if (!canSee(me) && !me.admin) return J({ error: 'No permission' }, 403);
  const cost = me.admin || canCost(me);
  if (req.method === 'GET') {
    const pm = prevMonth(mo), Q = (await quotesOf(env, co, [mo, pm])).filter(accepted);
    // 📊 open position today: units bought from companies − units sold to them
    const LIM = P(await kvGet(env, `x:corp:poslim:${co}`), {}), pos = {};
    for (const q of Q) if (dealDay(q) === today) { const x = pos[q.c] || (pos[q.c] = { c: q.c, bought: 0, sold: 0, kwd: 0, n: 0 }); if (q.side === 'buy') x.bought += +q.amt || 0; else x.sold += +q.amt || 0; x.kwd += +q.kwd || 0; x.n++; }
    for (const c of Object.keys(LIM)) if (!pos[c]) pos[c] = { c, bought: 0, sold: 0, kwd: 0, n: 0 };
    const position = Object.values(pos).map((x) => ({ ...x, kwd: r3(x.kwd), net: x.bought - x.sold, lim: +LIM[x.c] || 0 })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
    // 🚩 large deals (this month and last)
    const AML = { kwd: 0, ...P(await kvGet(env, `x:corp:aml:${co}`), {}) }, OK = P(await kvGet(env, `x:corp:amlok:${co}`), {});
    const big = AML.kwd > 0 ? Q.filter((q) => (+q.kwd || 0) >= AML.kwd).sort((a, b) => (a.stAt || a.at) < (b.stAt || b.at) ? 1 : -1).slice(0, 60)
      .map((q) => ({ id: q.id, at: q.stAt || q.at, company: q.company, c: q.c, side: q.side, amt: q.amt, kwd: q.kwd, by: q.by, ok: OK[q.id] || null })) : [];
    // 🏆 ranking: this month against last month
    const rk = {}; for (const q of Q) { const m = kwMonth(q.stAt || q.at); if (m !== mo && m !== pm) continue; const id = q.cid || q.company; const x = rk[id] || (rk[id] = { cid: q.cid, name: q.company || '—', kwd: 0, n: 0, p: 0, prev: 0 });
      if (m === mo) { x.kwd += +q.kwd || 0; x.n++; const p = profitOf(q); if (p != null) x.p += p; } else x.prev += +q.kwd || 0; }
    const rank = Object.values(rk).filter((x) => x.kwd > 0 || x.prev > 0).map((x) => ({ ...x, kwd: r3(x.kwd), prev: r3(x.prev), p: cost ? r3(x.p) : undefined })).sort((a, b) => b.kwd - a.kwd || b.prev - a.prev);
    // 📣 today's price to every authorized company
    const cos = await corpCos0(env, co), CT = P(await kvGet(env, `x:corp:ct:${co}`), {}), SP = P(await kvGet(env, `x:corp:sp:${co}:${today}`), {});
    const send = [];
    for (const c of cos) { const ph = [];
      for (const x of CT[c.id] || []) if (waNum(x.mob)) ph.push({ n: x.n || x.role || '', mob: waNum(x.mob), main: !!x.main });
      if (!ph.length) { const r = P(await kvGet(env, `x:corp:reg:${co}:${c.id}`), {}); const m0 = waNum((r.info || {}).mob) || waNum((r.info || {}).phone); if (m0) ph.push({ n: '', mob: m0, main: true }); }
      send.push({ id: c.id, name: c.name, d: c.d || 0, phones: ph.sort((a, b) => b.main - a.main).slice(0, 3), sent: SP[c.id] || null }); }
    const text = await priceText(env, co, 0);
    // ⭐ ratings
    const RT = P(await kvGet(env, `x:corp:rate:${co}`), []), byCo = {}, bySt = {};
    for (const r of RT) { const a = byCo[r.cid || r.company] || (byCo[r.cid || r.company] = { name: r.company, n: 0, s: 0 }); a.n++; a.s += r.s; const b = bySt[r.by] || (bySt[r.by] = { by: r.by, n: 0, s: 0 }); b.n++; b.s += r.s; }
    const avg = (o) => Object.values(o).map((x) => ({ ...x, avg: Math.round((x.s / x.n) * 10) / 10 })).sort((a, b) => b.n - a.n);
    return J({ today, month: mo, prev: pm, cost, admin: !!me.admin, position, aml: { kwd: AML.kwd, list: big }, rank, send, text, tiers: P(await kvGet(env, `x:corp:tier:${co}`), {}),
      curs: ((await load(env, co)).cur || []).map((x) => x.c), ratings: { n: RT.length, avg: RT.length ? Math.round((RT.reduce((s, r) => s + r.s, 0) / RT.length) * 10) / 10 : null, byCo: avg(byCo), byStaff: avg(bySt), last: RT.slice(0, 10) } });
  }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'poslim') { if (!cost) return J({ error: 'Only who may see costs' }, 403); const L = {}; for (const [c, v] of Object.entries(b.lim || {}).slice(0, 40)) if (/^[A-Z]{3}$/.test(c) && +v > 0) L[c] = Math.round(+v); await kvPut(env, `x:corp:poslim:${co}`, L); return J({ ok: true }); }
  if (b.act === 'aml') { if (!cost) return J({ error: 'Only who may see costs' }, 403); await kvPut(env, `x:corp:aml:${co}`, { kwd: Math.max(0, Math.round(+b.kwd || 0)) }); return J({ ok: true }); }
  if (b.act === 'amlok') { if (!cost) return J({ error: 'Only who may see costs' }, 403); const k = `x:corp:amlok:${co}`, OK = P(await kvGet(env, k), {}); const id = S(b.id, 40); if (!id) return J({ error: 'Pick a deal' }, 400);
    if (b.undo) delete OK[id]; else OK[id] = { by: me.name || me.u, at, note: S(b.note, 200) }; await kvPut(env, k, OK); return J({ ok: true }); }
  if (b.act === 'sent') { if (!canPost(me) && !me.admin) return J({ error: 'No permission' }, 403); const k = `x:corp:sp:${co}:${today}`, SP = P(await kvGet(env, k), {}), id = S(b.cid, 40); if (!id) return J({ error: 'Pick a company' }, 400);
    if (b.undo) delete SP[id]; else SP[id] = { at, by: me.name || me.u }; await kvPut(env, k, SP); return J({ ok: true }); }
  if (b.act === 'text') { const cos = await corpCos0(env, co), c = cos.find((x) => x.id === S(b.cid, 40)); return J({ text: await priceText(env, co, c ? c.d : 0) }); }
  if (b.act === 'tiers') { if (!cost) return J({ error: 'Only who may see costs' }, 403); const T = {};
    for (const [c, L] of Object.entries(b.tiers || {}).slice(0, 40)) { if (!/^[A-Z]{3}$/.test(c) || !Array.isArray(L)) continue;
      const rows = L.slice(0, 4).map((x) => ({ upTo: x.upTo == null || x.upTo === '' ? null : Math.round(+x.upTo), f: Math.round((+x.f || 0) * 1000) / 1000 })).filter((x) => (x.upTo == null || x.upTo > 0) && x.f >= 0 && x.f <= 100);
      rows.sort((a, b2) => (a.upTo == null ? 1 : b2.upTo == null ? -1 : a.upTo - b2.upTo)); if (rows.some((x) => x.f > 0)) T[c] = rows; }
    await kvPut(env, `x:corp:tier:${co}`, T); return J({ ok: true, tiers: T }); }
  if (b.act === 'ratelink') {   // the deal confirmation carries a rating link: the page makes the token, the server keeps it
    const tok = String(b.tok || ''); if (!/^[A-Za-z0-9]{16,40}$/.test(tok)) return J({ error: 'Bad token' }, 400);
    const Q = P(await kvGet(env, `x:corp:q:${co}`), []), q = Q.find((x) => x.id === S(b.qid, 40)); if (!q) return J({ error: 'Not found' }, 404);
    if (await kvGet(env, `x:corp:rt:${tok}`)) return J({ ok: true });
    await kvPut(env, `x:corp:rt:${tok}`, { co, qid: q.id, cid: q.cid || '', company: q.company || '', by: q.by || '', at }); return J({ ok: true }); }
  return J({ error: 'Unknown action' }, 400);
}

// 🔔 every few minutes: large deals and positions over their limit → one phone alert each
export async function corpDeskTick(env, push) {
  const now = Date.now(), last = +(await kvGet(env, 'x:corpdesk:tick')) || 0; if (now - last < 5 * 60e3) return; await kvPut(env, 'x:corpdesk:tick', String(now));
  const { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'x:corp:q:%'").all();
  for (const row of results || []) { const co = row.k.slice(9); if (!/^\d{1,12}$/.test(co)) continue;
    try { const Q = P(await kvGet(env, row.k), []).filter(accepted), today = kwDay();
      const AML = P(await kvGet(env, `x:corp:aml:${co}`), {}); if (+AML.kwd > 0) { const ak = `x:corp:amlal:${co}`, done = P(await kvGet(env, ak), []), big = Q.filter((q) => (+q.kwd || 0) >= +AML.kwd && !done.includes(q.id) && now - Date.parse(q.stAt || q.at) < 2 * 864e5);
        if (big.length) { await kvPut(env, ak, [...big.map((q) => q.id), ...done].slice(0, 500));
          await alertAdmins(env, co, '🚩 Large corporate deal', big.slice(0, 4).map((q) => `${q.company || '—'} · ${q.c} ${(+q.amt).toLocaleString('en-US')} = ${(+q.kwd).toLocaleString('en-US')} KWD · by ${q.by}`).join(' | ') + ' — review it in Corporate › Desk', push); } }
      const LIM = P(await kvGet(env, `x:corp:poslim:${co}`), {}); if (Object.keys(LIM).length) { const pk = `x:corp:posal:${co}:${today}`, SENT = P(await kvGet(env, pk), {}), net = {};
        for (const q of Q) if (dealDay(q) === today) net[q.c] = (net[q.c] || 0) + (q.side === 'buy' ? 1 : -1) * (+q.amt || 0);
        const over = Object.entries(net).filter(([c, n]) => +LIM[c] > 0 && Math.abs(n) > +LIM[c] && !SENT[c]);
        if (over.length) { for (const [c] of over) SENT[c] = 1; await kvPut(env, pk, SENT);
          await alertAdmins(env, co, '📊 Open position over the limit', over.map(([c, n]) => `${c} ${n > 0 ? 'long' : 'short'} ${Math.abs(n).toLocaleString('en-US')} (limit ${(+LIM[c]).toLocaleString('en-US')})`).join(' | '), push); } }
    } catch (e) {} }
}

// ⭐ /cr/<token>: the company rates the service after a deal (no sign-in)
export async function corpRatePage(env, tok, brand) {
  const r = /^[A-Za-z0-9]{16,40}$/.test(tok) ? P(await kvGet(env, `x:corp:rt:${tok}`), null) : null;
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const name = esc((brand && brand.name) || 'Exchange');
  const body = !r ? '<p class="m">This link is not valid.</p>' : r.done ? '<p class="m">✓ Thank you — your rating was received.</p>' : `
    <p class="m">${esc(r.company)}</p><div class="st" id="st">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-s="${n}" aria-label="${n}">★</button>`).join('')}</div>
    <textarea id="nt" rows="3" maxlength="300" placeholder="Anything to add? (optional) · ملاحظة (اختياري)"></textarea><button id="go" class="go" type="button" disabled>Send · إرسال</button><p class="m" id="ms"></p>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} · Rate our service</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1f5c;font-family:Cairo,Tahoma,sans-serif;color:#0c1d55}.c{background:#fff;border-radius:20px;padding:28px 24px;width:min(420px,92vw);text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.35)}
h1{font-size:22px;margin:0 0 4px}.m{color:#5b6b8c;font-weight:700}.st{display:flex;justify-content:center;gap:6px;margin:14px 0}.st button{font-size:40px;line-height:1;border:0;background:none;color:#cbd5e1;cursor:pointer}.st button.on{color:#f2a600}
textarea{width:100%;box-sizing:border-box;border:1.5px solid #d5ddec;border-radius:12px;padding:10px;font:inherit}.go{margin-top:12px;width:100%;height:46px;border:0;border-radius:12px;background:#16a34a;color:#fff;font:800 16px Cairo,Tahoma,sans-serif;cursor:pointer}.go:disabled{opacity:.5}</style></head>
<body><div class="c"><h1>${name}</h1><p class="m">How was our service? · كيف كانت خدمتنا؟</p>${body}</div>
<script>(()=>{const st=document.getElementById('st');if(!st)return;let s=0;st.onclick=(e)=>{const b=e.target.closest('button');if(!b)return;s=+b.dataset.s;[...st.children].forEach((x)=>x.classList.toggle('on',+x.dataset.s<=s));document.getElementById('go').disabled=false;};
document.getElementById('go').onclick=async()=>{const g=document.getElementById('go');g.disabled=true;const r=await fetch('/api/corprating',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tok:${JSON.stringify(tok)},s,note:document.getElementById('nt').value})}).then((x)=>x.json()).catch(()=>({error:'Try again'}));
document.getElementById('ms').textContent=r.ok?'✓ Thank you · شكراً لك':(r.error||'Try again');if(r.ok){st.remove();document.getElementById('nt').remove();g.remove();}else g.disabled=false;};})();</script></body></html>`;
}
export async function corpRateApi(req, env) {
  const b = await req.json().catch(() => ({})), tok = String(b.tok || ''); if (!/^[A-Za-z0-9]{16,40}$/.test(tok)) return J({ error: 'Not valid' }, 400);
  const k = `x:corp:rt:${tok}`, r = P(await kvGet(env, k), null); if (!r) return J({ error: 'Not valid' }, 404); if (r.done) return J({ error: 'Already rated — thank you' }, 409);
  const s = Math.round(+b.s); if (!(s >= 1 && s <= 5)) return J({ error: 'Pick the stars' }, 400);
  r.done = new Date().toISOString(); await kvPut(env, k, r);
  const rk = `x:corp:rate:${r.co}`, L = P(await kvGet(env, rk), []); L.unshift({ at: r.done, qid: r.qid, cid: r.cid, company: r.company, by: r.by, s, note: S(b.note, 300) }); await kvPut(env, rk, L.slice(0, 500));
  if (s <= 2) await alertAdmins(env, r.co, '⭐ Low company rating', `${r.company || '—'} gave ${s}/5 after a deal by ${r.by}${b.note ? ' — ' + S(b.note, 120) : ''}`);
  return J({ ok: true });
}
