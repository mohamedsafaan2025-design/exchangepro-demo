// 💹 Finance › Remittance results: the daily "Remittance Summary" per branch, saved per day,
// with yesterday / same day last week / month to date, notes, and a month view. Admins only.
// kv: x:rem:<co>:<YYYY-MM-DD> = { rows:[{n,tr,fx,lcy,bank,comm,exv,vat,inc,tot}], at, by }
//     x:rem:idx:<co>          = [days saved, newest first]
const P = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const kvDel = (env, k) => env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(k).run();
const DAY = /^\d{4}-\d{2}-\d{2}$/, MON = /^\d{4}-\d{2}$/;
const kwDay = (ms = Date.now()) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const r3 = (x) => Math.round((+x || 0) * 1000) / 1000;
const F = ['tr', 'fx', 'lcy', 'bank', 'comm', 'exv', 'vat', 'inc', 'tot'];

const clean = (rows) => (Array.isArray(rows) ? rows : []).slice(0, 80).map((r) => {
  const o = { n: String((r && r.n) || '').replace(/\s+/g, ' ').trim().slice(0, 60) };
  F.forEach((k) => { const v = +(r && r[k]); o[k] = Number.isFinite(v) ? (k === 'tr' ? Math.round(v) : Math.round(v * 1000) / 1000) : 0; });
  return o;
}).filter((r) => r.n && !/grand\s*total/i.test(r.n));
const sum = (rows) => { const o = { tr: 0, fx: 0, lcy: 0, bank: 0, comm: 0, exv: 0, vat: 0, inc: 0, tot: 0 }; (rows || []).forEach((r) => F.forEach((k) => (o[k] += +r[k] || 0))); F.forEach((k) => (o[k] = k === 'tr' ? o[k] : r3(o[k]))); o.b = (rows || []).length; return o; };
const dayOf = async (env, co, d) => P(await kvGet(env, `x:rem:${co}:${d}`), null);
const idxOf = async (env, co) => P(await kvGet(env, `x:rem:idx:${co}`), []);

const nice = (s) => String(s).split(' ').map((w) => (/\d/.test(w) && w.length <= 4 ? w.toUpperCase() : w.toLowerCase().replace(/(^|[(\-])([a-z])/g, (a, b, c) => b + c.toUpperCase()))).join(' ');
// 📌 notes, written from the numbers (both languages)
function notesOf(rows0, prev0, hist0) {
  const nm = (L) => L.map((r) => ({ ...r, n: nice(r.n) })), rows = nm(rows0), prev = prev0 && { ...prev0, rows: nm(prev0.rows) }, hist = hist0.map((h) => ({ ...h, rows: nm(h.rows) }));
  const S = sum(rows), N = [], by = (k) => [...rows].sort((a, b) => b[k] - a[k]), f3 = (x) => r3(x).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 }), pc = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  if (!rows.length || !S.inc) return N;
  const top = by('inc')[0]; N.push({ en: `${top.n} is the top source: ${f3(top.inc)} KWD, ${pc(top.inc, S.inc)}% of income, from ${top.tr} transactions.`, ar: `${top.n} أكبر مصدر: ${f3(top.inc)} د.ك، ${pc(top.inc, S.inc)}% من الدخل، من ${top.tr} حوالة.` });
  const big = rows.filter((r) => r.tr && r.lcy / r.tr > 3 * (S.lcy / S.tr) && r.inc / S.inc > 0.1);
  big.forEach((r) => N.push({ en: `${r.n}: ${pc(r.inc, S.inc)}% of income from only ${r.tr} transactions (average ${Math.round(r.lcy / r.tr).toLocaleString('en-US')} KWD each), margin ${(r.inc / r.lcy * 100).toFixed(2)}%.`, ar: `${r.n}: ${pc(r.inc, S.inc)}% من الدخل من ${r.tr} حوالة بس (متوسط ${Math.round(r.lcy / r.tr).toLocaleString('en-US')} د.ك للحوالة)، والهامش ${(r.inc / r.lcy * 100).toFixed(2)}%.` }));
  const mostTr = by('tr')[0]; if (mostTr !== top) N.push({ en: `Most transactions: ${mostTr.n}, ${mostTr.tr} (${f3(mostTr.inc)} KWD).`, ar: `أكثر عدد حوالات: ${mostTr.n}، ${mostTr.tr} حوالة (${f3(mostTr.inc)} د.ك).` });
  const per = rows.filter((r) => r.tr >= 5).map((r) => ({ n: r.n, v: r.inc / r.tr })).sort((a, b) => a.v - b.v).slice(0, 3);
  if (per.length) N.push({ en: `Lowest income per transaction: ${per.map((x) => `${x.n} ${x.v.toFixed(3)}`).join(', ')} (average ${(S.inc / S.tr).toFixed(3)}).`, ar: `أقل دخل للحوالة: ${per.map((x) => `${x.n} ${x.v.toFixed(3)}`).join('، ')} (المتوسط ${(S.inc / S.tr).toFixed(3)}).` });
  // vs each branch's own recent average (needs 3+ earlier days)
  if (hist.length >= 3) {
    rows.forEach((r) => { const L = hist.map((h) => (h.rows.find((x) => x.n === r.n) || {}).inc).filter((v) => v > 0); if (L.length < 3) return; const avg = L.reduce((a, b) => a + b, 0) / L.length;
      if (r.inc < avg * 0.7) N.push({ warn: 1, en: `⚠ ${r.n} is ${Math.round((1 - r.inc / avg) * 100)}% below its own average (${f3(r.inc)} vs ${f3(avg)}).`, ar: `⚠ ${r.n} أقل ${Math.round((1 - r.inc / avg) * 100)}% من متوسطه (${f3(r.inc)} مقابل ${f3(avg)}).` });
      else if (r.inc > avg * 1.5 && r.inc >= 50) N.push({ en: `▲ ${r.n} is ${Math.round((r.inc / avg - 1) * 100)}% above its own average.`, ar: `▲ ${r.n} أعلى ${Math.round((r.inc / avg - 1) * 100)}% من متوسطه.` }); });
    hist[0] && hist[0].rows.forEach((h) => { if (h.inc > 0 && !rows.find((x) => x.n === h.n)) N.push({ warn: 1, en: `⚠ ${h.n} is missing today.`, ar: `⚠ ${h.n} مو موجود في تقرير اليوم.` }); });
  }
  if (prev) { const P0 = sum(prev.rows), m0 = P0.lcy ? P0.inc / P0.lcy : 0, m1 = S.lcy ? S.inc / S.lcy : 0; if (m0 && Math.abs(m1 - m0) / m0 >= 0.1) N.push({ warn: m1 < m0 ? 1 : 0, en: `Margin ${(m1 * 100).toFixed(2)}% vs ${(m0 * 100).toFixed(2)}% last report.`, ar: `الهامش ${(m1 * 100).toFixed(2)}% مقابل ${(m0 * 100).toFixed(2)}% في التقرير اللي قبله.` }); }
  if (S.bank > 0) { const b = by('bank')[0]; N.push({ en: `Bank charges: ${f3(S.bank)} KWD (most: ${b.n} ${f3(b.bank)}).`, ar: `رسوم البنك: ${f3(S.bank)} د.ك (الأكثر: ${b.n} ${f3(b.bank)}).` }); }
  return N;
}

export async function remitApi(req, env, me, url) {
  if (!me.admin) return J({ error: 'Admins only' }, 403);
  const co = me.co, idx = await idxOf(env, co);
  if (req.method === 'GET') {
    const m = url.searchParams.get('m');
    if (m && MON.test(m)) {
      const days = idx.filter((d) => d.startsWith(m)).sort(), L = [];
      for (const d of days) { const x = await dayOf(env, co, d); if (x) L.push({ d, rows: x.rows }); }
      const br = {}; L.forEach((x) => x.rows.forEach((r) => { const b = (br[r.n] = br[r.n] || { n: r.n, days: 0, ...Object.fromEntries(F.map((k) => [k, 0])) }); b.days++; F.forEach((k) => (b[k] += r[k])); }));
      const pm = new Date(Date.parse(m + '-01T00:00:00Z') - 864e5).toISOString().slice(0, 7), pdays = idx.filter((d) => d.startsWith(pm)); let prevSum = null;
      if (pdays.length) { const PL = []; for (const d of pdays) { const x = await dayOf(env, co, d); if (x) PL.push(...x.rows); } prevSum = { ...sum(PL), days: pdays.length }; }
      return J({ m, days: L.map((x) => ({ d: x.d, ...sum(x.rows) })), total: { ...sum(L.flatMap((x) => x.rows)), days: L.length }, branches: Object.values(br).map((b) => ({ ...b, ...Object.fromEntries(F.map((k) => [k, k === 'tr' ? b[k] : r3(b[k])])) })).sort((a, b) => b.inc - a.inc), prev: prevSum, months: [...new Set(idx.map((d) => d.slice(0, 7)))].sort().reverse() });
    }
    let d = url.searchParams.get('d'); if (!d || !DAY.test(d)) d = idx[0] || kwDay();
    const cur = await dayOf(env, co, d), older = idx.filter((x) => x < d).sort().reverse(), prevD = older[0] || null, prev = prevD ? await dayOf(env, co, prevD) : null;
    const wk = addDays(d, -7), week = idx.includes(wk) ? await dayOf(env, co, wk) : null;
    const hist = []; for (const x of older.slice(0, 7)) { const v = await dayOf(env, co, x); if (v) hist.push(v); }
    const mDays = idx.filter((x) => x.startsWith(d.slice(0, 7)) && x <= d), MR = []; for (const x of mDays) { const v = x === d ? cur : await dayOf(env, co, x); if (v) MR.push(...v.rows); }
    return J({ d, idx: idx.slice(0, 120), day: cur ? { rows: cur.rows, at: cur.at, by: cur.by, sum: sum(cur.rows) } : null,
      prev: prev ? { d: prevD, sum: sum(prev.rows), rows: prev.rows } : null, week: week ? { d: wk, sum: sum(week.rows) } : null,
      mtd: { ...sum(MR), days: mDays.length }, notes: cur ? notesOf(cur.rows, prev, hist) : [] });
  }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'save') {
    const d = String(b.d || ''); if (!DAY.test(d) || d > kwDay(Date.now() + 864e5)) return J({ error: 'Pick a valid date' }, 400);
    const rows = clean(b.rows); if (!rows.length) return J({ error: 'No branch rows' }, 400);
    const names = new Set(); for (const r of rows) { if (names.has(r.n)) return J({ error: `"${r.n}" is listed twice` }, 400); names.add(r.n); }
    await kvPut(env, `x:rem:${co}:${d}`, { rows, at: new Date().toISOString(), by: String(me.name || me.u).slice(0, 60) });
    if (!idx.includes(d)) { idx.push(d); idx.sort().reverse(); await kvPut(env, `x:rem:idx:${co}`, idx.slice(0, 1200)); }
    return J({ ok: true, d });
  }
  if (b.act === 'del') {
    const d = String(b.d || ''); if (!DAY.test(d)) return J({ error: 'Bad date' }, 400);
    await kvDel(env, `x:rem:${co}:${d}`); await kvPut(env, `x:rem:idx:${co}`, idx.filter((x) => x !== d)); return J({ ok: true });
  }
  return J({ error: 'Unknown' }, 400);
}

// 📅 on the 1st (after 9 AM Kuwait), tell the admins last month's report is ready
export async function remitTick(env, note) {
  const k = new Date(Date.now() + 3 * 3600e3); if (k.getUTCDate() !== 1 || k.getUTCHours() < 9) return;
  const pm = new Date(Date.parse(kwDay().slice(0, 8) + '01T00:00:00Z') - 864e5).toISOString().slice(0, 7);
  const { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'x:rem:idx:%'").all();
  for (const r of results || []) { const co = r.k.slice(10), mk = `x:rem:mn:${co}`; if ((await kvGet(env, mk)) === pm) continue; await kvPut(env, mk, pm);
    const idx = await idxOf(env, co), days = idx.filter((d) => d.startsWith(pm)); if (!days.length) continue;
    const L = []; for (const d of days) { const x = await dayOf(env, co, d); if (x) L.push(...x.rows); } const S = sum(L);
    await note(env, co, { t: '📅 Remittance month report ready', b: `${pm.slice(5)}/${pm.slice(2, 4)}: ${days.length} days · ${S.tr} transactions · income ${r3(S.inc).toFixed(3)} KWD`, k: 'remit', href: `remit.html?m=${pm}` }); }
}
