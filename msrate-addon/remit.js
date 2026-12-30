// 💹 Finance › Remittance results: the daily "Remittance Summary" per branch, saved per day,
// with yesterday / same day last week / month to date, notes, and a month view. Admins only.
// kv: x:rem:<co>:<YYYY-MM-DD> = { rows:[{n,tr,fx,lcy,bank,comm,exv,vat,inc,tot}], at, by }
//     x:rem:idx:<co>          = [days saved, newest first]
const P = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
import { binPut } from './tools.js';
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

// 🤖 Cloudflare Workers AI (the site's free AI binding): try each model in turn
const VISION = ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/mistralai/mistral-small-3.1-24b-instruct', '@cf/google/gemma-3-12b-it'];
export const TEXT = ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/mistralai/mistral-small-3.1-24b-instruct'];
const outText = (r) => { const x = r && (r.response ?? r.result?.response ?? r.choices?.[0]?.message?.content); return typeof x === 'string' ? x : x ? JSON.stringify(x) : ''; };
export async function aiRun(env, models, input) {
  if (!env.AI || !env.AI.run) throw new Error('AI is not available on this site (no Workers AI binding)');
  const errs = []; for (const m of models) { try { const r = await env.AI.run(m, input); const s = outText(r).trim(); if (s) return { text: s, model: m }; errs.push(m.split('/').pop() + ': empty'); } catch (e) { errs.push(m.split('/').pop() + ': ' + String(e && e.message || e).slice(0, 120)); } }
  throw new Error('AI failed — ' + errs.join(' · '));
}
const jsonIn = (s) => { const a = s.indexOf('{'), b = s.lastIndexOf('}'); if (a < 0 || b < a) return null; try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; } };
// a daily cap, so the free AI allowance is not used up by mistake
export async function aiQuota(env, co) { const k = `x:rem:aiq:${co}:${kwDay()}`, n = +(await kvGet(env, k)) || 0; if (n >= 80) return false; await kvPut(env, k, String(n + 1)); return true; }
const csvOf = (d, rows) => rows.map((r) => [d, r.n, r.tr, Math.round(r.lcy), r3(r.comm), r3(r.exv), r3(r.inc)].join(',')).join('\n');

// 🎯 targets per month (income per branch); a month with none uses the latest earlier month's
const mDays = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const prevMon = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1)).toISOString().slice(0, 7);
async function tgOf(env, co, m) { let x = m; for (let i = 0; i < 13; i++) { const v = P(await kvGet(env, `x:rem:tg:${co}:${x}`), null); if (v && Object.keys(v).length) return { t: v, from: x }; x = prevMon(x); } return { t: {}, from: null }; }
const cfgOf = async (env, co) => ({ rem: true, hour: 11, alert: true, week: true, ...P(await kvGet(env, `x:rem:cfg:${co}`), {}) });
const weekStart = (d) => addDays(d, -new Date(d + 'T00:00:00Z').getUTCDay());   // weeks run Sunday → Saturday
const xe = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const xsheet = (name, head, rows) => `<Worksheet ss:Name="${xe(name).slice(0, 31)}"><Table><Row>${head.map((h) => `<Cell ss:StyleID="h"><Data ss:Type="String">${xe(h)}</Data></Cell>`).join('')}</Row>${rows.map((r) => `<Row>${r.map((v) => (typeof v === 'number' && isFinite(v) ? `<Cell><Data ss:Type="Number">${v}</Data></Cell>` : `<Cell><Data ss:Type="String">${xe(v)}</Data></Cell>`)).join('')}</Row>`).join('')}</Table></Worksheet>`;
// 🎯 the targets for any span of days: each month's target × the share of that month inside the span
async function tgSpan(env, co, from, to) { const o = {}; if (!from || !to || to < from) return o; let m = from.slice(0, 7);
  for (let i = 0; i < 14 && m <= to.slice(0, 7); i++) { const md = mDays(m), a = from > m + '-01' ? from : m + '-01', z = to < `${m}-${String(md).padStart(2, '0')}` ? to : `${m}-${String(md).padStart(2, '0')}`, n = spanOf(a, z), tg = (await tgOf(env, co, m)).t;
    Object.entries(tg).forEach(([b, v]) => (o[b] = (o[b] || 0) + (+v || 0) * n / md)); m = new Date(Date.parse(m + '-01T00:00:00Z') + 32 * 864e5).toISOString().slice(0, 7); }
  Object.keys(o).forEach((b) => (o[b] = r3(o[b]))); return o; }
async function daysIn(env, co, idx, from, to) { const L = []; for (const d of idx.filter((x) => x >= from && x <= to).sort()) { const v = await dayOf(env, co, d); if (v) L.push({ d, rows: v.rows }); } return L; }
const brSum = (L) => { const br = {}; L.forEach((x) => x.rows.forEach((r) => { const b = (br[r.n] = br[r.n] || { n: r.n, days: 0, ...Object.fromEntries(F.map((k) => [k, 0])) }); b.days++; F.forEach((k) => (b[k] += r[k])); })); return Object.values(br).map((b) => ({ ...b, ...Object.fromEntries(F.map((k) => [k, k === 'tr' ? b[k] : r3(b[k])])) })).sort((a, b) => b.inc - a.inc); };

// 📆 period reports (from → to), saved apart from the daily ones
// kv: x:rem:per:<co>:<from>_<to> = { from, to, rows, at, by } ; x:rem:pidx:<co> = [ids, newest first]
const PID = /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/;
const spanOf = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
const shiftMon = (d, n) => { const x = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1 + n, 1)), last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); return `${x.toISOString().slice(0, 8)}${String(Math.min(+d.slice(8), last)).padStart(2, '0')}`; };
const perOf = async (env, co, id) => P(await kvGet(env, `x:rem:per:${co}:${id}`), null);
// what to compare a period with: the same dates last month, else last year, else the latest saved period before it
function cmpId(id, ids) { const [f, to] = id.split('_'), m1 = `${shiftMon(f, -1)}_${shiftMon(to, -1)}`, y1 = `${shiftMon(f, -12)}_${shiftMon(to, -12)}`;
  if (ids.includes(m1)) return { id: m1, why: 'month' }; if (ids.includes(y1)) return { id: y1, why: 'year' };
  const before = ids.filter((x) => x.split('_')[1] < f).sort((a, b) => (a.split('_')[1] < b.split('_')[1] ? 1 : -1)); return before[0] ? { id: before[0], why: 'before' } : null; }

// the period chosen in the compare window wins; otherwise the automatic choice
const cmpFor = (cur, id, ids) => (cur && cur.cmp && cur.cmp !== id && ids.includes(cur.cmp) ? { id: cur.cmp, why: 'chosen' } : cmpId(id, ids));

export async function remitApi(req, env, me, url, hooks = {}) {
  if (!me.admin) return J({ error: 'Admins only' }, 403);
  const co = me.co, idx = await idxOf(env, co);
  if (req.method === 'GET') {
    const m = url.searchParams.get('m');
    if (m && MON.test(m)) {
      const days = idx.filter((d) => d.startsWith(m)).sort(), L = [];
      for (const d of days) { const x = await dayOf(env, co, d); if (x) L.push({ d, rows: x.rows }); }
      const br = {}; L.forEach((x) => x.rows.forEach((r) => { const b = (br[r.n] = br[r.n] || { n: r.n, days: 0, ...Object.fromEntries(F.map((k) => [k, 0])) }); b.days++; F.forEach((k) => (b[k] += r[k])); }));
      const pm = new Date(Date.parse(m + '-01T00:00:00Z') - 864e5).toISOString().slice(0, 7), pdays = idx.filter((d) => d.startsWith(pm)); let prevSum = null;
      let prevBr = []; if (pdays.length) { const PL = [], PD = []; for (const d of pdays) { const x = await dayOf(env, co, d); if (x) { PL.push(...x.rows); PD.push({ d, rows: x.rows }); } } prevSum = { ...sum(PL), days: pdays.length, from: pdays[pdays.length - 1] < pdays[0] ? pdays[pdays.length - 1] : [...pdays].sort()[0], to: [...pdays].sort().pop() }; prevBr = brSum(PD).map((b) => ({ n: b.n, inc: b.inc, tr: b.tr })); }
      const grid = {}; L.forEach((x) => x.rows.forEach((r) => ((grid[r.n] = grid[r.n] || {})[x.d.slice(8)] = r3(r.inc))));
      const tg = await tgOf(env, co, m), md = mDays(m), isCur = m === kwDay().slice(0, 7), tot0 = sum(L.flatMap((x) => x.rows));
      const proj = L.length ? (isCur ? r3((tot0.inc / L.length) * md) : tot0.inc) : 0;
      return J({ grid, tg: tg.t, tgFrom: tg.from, mdays: md, isCur, proj, cfg: await cfgOf(env, co), days: L.map((x) => ({ d: x.d, ...sum(x.rows) })), total: { ...sum(L.flatMap((x) => x.rows)), days: L.length }, branches: Object.values(br).map((b) => ({ ...b, ...Object.fromEntries(F.map((k) => [k, k === 'tr' ? b[k] : r3(b[k])])) })).sort((a, b) => b.inc - a.inc), prev: prevSum, prevBr, tgp: L.length ? await tgSpan(env, co, m + '-01', L[L.length - 1].d) : {}, from: L.length ? L[0].d : null, to: L.length ? L[L.length - 1].d : null, months: [...new Set(idx.map((d) => d.slice(0, 7)))].sort().reverse() });
    }
    if (url.searchParams.has('tr')) {   // 📈 the trend: the last 8 saved periods and the last 6 months of daily reports, per branch
      const ids = P(await kvGet(env, `x:rem:pidx:${co}`), []), per = [];
      for (const x of ids.slice(0, 40)) { const v = await perOf(env, co, x); if (v) per.push({ id: x, from: v.from, to: v.to, days: spanOf(v.from, v.to), sum: sum(v.rows), br: Object.fromEntries(v.rows.map((r) => [r.n, { inc: r3(r.inc), tr: r.tr }])) }); }
      per.sort((a, b) => (a.from < b.from ? -1 : 1)); const mons = [...new Set(idx.map((d) => d.slice(0, 7)))].sort().slice(-6), months = [];
      for (const m of mons) { const L = await daysIn(env, co, idx, m + '-01', m + '-31'); if (!L.length) continue; months.push({ m, days: L.length, sum: sum(L.flatMap((x) => x.rows)), br: Object.fromEntries(brSum(L).map((b) => [b.n, { inc: b.inc, tr: b.tr }])) }); }
      return J({ periods: per.slice(-8), months });
    }
    if (url.searchParams.has('p')) {
      const ids = P(await kvGet(env, `x:rem:pidx:${co}`), []); let id = url.searchParams.get('p'); if (!PID.test(id || '') || !ids.includes(id)) id = ids[0] || null;
      const list = []; for (const x of ids.slice(0, 200)) { const v = await perOf(env, co, x); if (v) list.push({ id: x, from: v.from, to: v.to, days: spanOf(v.from, v.to), inc: sum(v.rows).inc }); }
      if (!id) return J({ id: null, list });
      const cur = await perOf(env, co, id), c = cmpFor(cur, id, ids), cv = c ? await perOf(env, co, c.id) : null, days = spanOf(cur.from, cur.to);
      return J({ id, list, from: cur.from, to: cur.to, days, rows: cur.rows, at: cur.at, by: cur.by, sum: sum(cur.rows),
        cmp: cv ? { id: c.id, why: c.why, from: cv.from, to: cv.to, days: spanOf(cv.from, cv.to), rows: cv.rows, sum: sum(cv.rows) } : null,
        notes: notesOf(cur.rows, cv, []), tg: (await tgOf(env, co, cur.from.slice(0, 7))).t, tgp: await tgSpan(env, co, cur.from, cur.to), ai: { ar: P(await kvGet(env, `x:rem:ai:${co}:p:${id}:ar`), null), en: P(await kvGet(env, `x:rem:ai:${co}:p:${id}:en`), null) } });
    }
    const xp = url.searchParams.get('xp');
    if (xp && PID.test(xp)) {   // 📥 a period as an Excel file (with the compared period)
      const ids = P(await kvGet(env, `x:rem:pidx:${co}`), []), cur = await perOf(env, co, xp); if (!cur) return J({ error: 'No such period' }, 404);
      const c = cmpFor(cur, xp, ids), cv = c ? await perOf(env, co, c.id) : null, days = spanOf(cur.from, cur.to), k = cv ? days / spanOf(cv.from, cv.to) : 1, dmy = (d) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(2, 4)}`, S = sum(cur.rows);
      const rows = [...cur.rows].sort((a, b) => b.inc - a.inc).map((r) => { const o = cv && cv.rows.find((x) => x.n === r.n); return [r.n, r.tr, r3(r.lcy), r3(r.comm), r3(r.exv), r3(r.bank), r3(r.inc), S.inc ? Math.round(r.inc / S.inc * 1000) / 10 : 0, r3(r.inc / days), r.tr ? r3(r.inc / r.tr) : 0, r.lcy ? Math.round(r.inc / r.lcy * 10000) / 100 : 0, ...(cv ? [o ? r3(o.inc) : '', o && o.inc ? Math.round((r.inc / (o.inc * k) - 1) * 1000) / 10 : ''] : [])]; });
      const head = ['Branch', 'Transactions', 'KWD amount', 'Commission', 'Ex. var', 'Bank charges', 'Total income', 'Share %', 'Income per day', 'Income per trans', 'Margin %', ...(cv ? [`Income ${dmy(cv.from)}-${dmy(cv.to)}`, 'Change %' + (k !== 1 ? ' (per day)' : '')] : [])];
      const xml = `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="h"><Font ss:Bold="1"/><Interior ss:Color="#DCE6F8" ss:Pattern="Solid"/></Style></Styles>`
        + xsheet(`${dmy(cur.from)} to ${dmy(cur.to)}`.replace(/\//g, '.'), head, [...rows, ['Total', S.tr, r3(S.lcy), r3(S.comm), r3(S.exv), r3(S.bank), r3(S.inc), 100, r3(S.inc / days), S.tr ? r3(S.inc / S.tr) : 0, S.lcy ? Math.round(S.inc / S.lcy * 10000) / 100 : 0, ...(cv ? [r3(sum(cv.rows).inc), Math.round((S.inc / (sum(cv.rows).inc * k) - 1) * 1000) / 10] : [])]])
        + xsheet('All columns', ['Branch', 'Trans', 'FX amount', 'KWD amount', 'Bank charges', 'Commission', 'Ex. var', 'VAT', 'Total income', 'Total amount'], cur.rows.map((r) => [r.n, ...F.map((f) => r[f])])) + '</Workbook>';
      return new Response(xml, { headers: { 'Content-Type': 'application/vnd.ms-excel; charset=utf-8', 'Content-Disposition': `attachment; filename="remittance-${xp}.xls"`, 'Cache-Control': 'no-store' } });
    }
    const xm = url.searchParams.get('x');
    if (xm && MON.test(xm)) {   // 📥 the month as an Excel file
      const L = await daysIn(env, co, idx, xm + '-01', xm + '-31'), BR = brSum(L), tg = (await tgOf(env, co, xm)).t, names = BR.map((b) => b.n), dmy = (d) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(2, 4)}`;
      const xml = `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="h"><Font ss:Bold="1"/><Interior ss:Color="#DCE6F8" ss:Pattern="Solid"/></Style></Styles>`
        + xsheet('Branch totals', ['Branch', 'Days', 'Transactions', 'KWD amount', 'Commission', 'Ex. var', 'Bank charges', 'Total income', 'Margin %', 'Target', 'Of target %'], BR.map((b) => [b.n, b.days, b.tr, r3(b.lcy), r3(b.comm), r3(b.exv), r3(b.bank), r3(b.inc), b.lcy ? Math.round(b.inc / b.lcy * 10000) / 100 : 0, +tg[b.n] || '', tg[b.n] ? Math.round(b.inc / tg[b.n] * 1000) / 10 : '']))
        + xsheet('Income by day', ['Date', ...names, 'Total'], L.map((x) => { const S = sum(x.rows); return [dmy(x.d), ...names.map((n) => r3((x.rows.find((r) => r.n === n) || {}).inc || 0)), r3(S.inc)]; }))
        + xsheet('Transactions by day', ['Date', ...names, 'Total'], L.map((x) => [dmy(x.d), ...names.map((n) => (x.rows.find((r) => r.n === n) || {}).tr || 0), sum(x.rows).tr]))
        + xsheet('All rows', ['Date', 'Branch', 'Trans', 'FX amount', 'KWD amount', 'Bank charges', 'Commission', 'Ex. var', 'VAT', 'Total income', 'Total amount'], L.flatMap((x) => x.rows.map((r) => [dmy(x.d), r.n, ...F.map((k) => r[k])])))
        + '</Workbook>';
      return new Response(xml, { headers: { 'Content-Type': 'application/vnd.ms-excel; charset=utf-8', 'Content-Disposition': `attachment; filename="remittance-${xm}.xls"`, 'Cache-Control': 'no-store' } });
    }
    const wq = url.searchParams.get('w');
    if (wq && DAY.test(wq)) {   // 🗓 a week (Sunday → Saturday) vs the week before
      const from = weekStart(wq), to = addDays(from, 6), pf = addDays(from, -7), L = await daysIn(env, co, idx, from, to), PL = await daysIn(env, co, idx, pf, addDays(from, -1));
      const BR = brSum(L), PB = brSum(PL), weeks = [...new Set(idx.map(weekStart))].sort().reverse().slice(0, 60);
      return J({ from, to, weeks, tgp: L.length ? await tgSpan(env, co, L[0].d, L[L.length - 1].d) : {}, days: L.map((x) => ({ d: x.d, ...sum(x.rows) })), sum: { ...sum(L.flatMap((x) => x.rows)), days: L.length }, prev: PL.length ? { ...sum(PL.flatMap((x) => x.rows)), days: PL.length } : null,
        branches: BR.map((b) => { const p = PB.find((x) => x.n === b.n); return { ...b, pinc: p ? p.inc : null, ptr: p ? p.tr : null, pdays: p ? p.days : 0 }; }), gone: PB.filter((p) => !BR.find((b) => b.n === p.n)).map((p) => p.n) });
    }
    let d = url.searchParams.get('d'); if (!d || !DAY.test(d)) d = idx[0] || kwDay();
    const cur = await dayOf(env, co, d), older = idx.filter((x) => x < d).sort().reverse(), prevD = older[0] || null, prev = prevD ? await dayOf(env, co, prevD) : null;
    const wk = addDays(d, -7), week = idx.includes(wk) ? await dayOf(env, co, wk) : null;
    const hist = []; for (const x of older.slice(0, 7)) { const v = await dayOf(env, co, x); if (v) hist.push(v); }
    const mDaysL = idx.filter((x) => x.startsWith(d.slice(0, 7)) && x <= d), MR = []; for (const x of mDaysL) { const v = x === d ? cur : await dayOf(env, co, x); if (v) MR.push(...v.rows); }
    const tg = await tgOf(env, co, d.slice(0, 7)), tgSum = Object.values(tg.t).reduce((a, b) => a + (+b || 0), 0);
    return J({ d, idx: idx.slice(0, 120), day: cur ? { rows: cur.rows, at: cur.at, by: cur.by, sum: sum(cur.rows) } : null,
      prev: prev ? { d: prevD, sum: sum(prev.rows), rows: prev.rows } : null, week: week ? { d: wk, sum: sum(week.rows) } : null,
      mtd: { ...sum(MR), days: mDaysL.length, mdays: mDays(d.slice(0, 7)), tg: r3(tgSum) }, notes: cur ? notesOf(cur.rows, prev, hist) : [], ai: { ar: P(await kvGet(env, `x:rem:ai:${co}:${d}:ar`), null), en: P(await kvGet(env, `x:rem:ai:${co}:${d}:en`), null) } });
  }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'save') {
    const d = String(b.d || ''); if (!DAY.test(d) || d > kwDay(Date.now() + 864e5)) return J({ error: 'Pick a valid date' }, 400);
    const rows = clean(b.rows); if (!rows.length) return J({ error: 'No branch rows' }, 400);
    const names = new Set(); for (const r of rows) { if (names.has(r.n)) return J({ error: `"${r.n}" is listed twice` }, 400); names.add(r.n); }
    await kvPut(env, `x:rem:${co}:${d}`, { rows, at: new Date().toISOString(), by: String(me.name || me.u).slice(0, 60) });
    if (!idx.includes(d)) { idx.push(d); idx.sort().reverse(); await kvPut(env, `x:rem:idx:${co}`, idx.slice(0, 1200)); }
    // 🔔 a branch far under its own average → one alert per day (only for recent days, not when filling in old ones)
    let alerted = 0;
    try { const cfg = await cfgOf(env, co), ak = `x:rem:al:${co}:${d}`;
      if (cfg.alert && hooks.note && d >= addDays(kwDay(), -2) && !(await kvGet(env, ak))) {
        const hist = []; for (const x of idx.filter((x) => x < d).slice(0, 7)) { const v = await dayOf(env, co, x); if (v) hist.push(v); }
        const low = []; if (hist.length >= 3) rows.forEach((r) => { const L = hist.map((h) => (h.rows.find((x) => x.n === r.n) || {}).inc).filter((v) => v > 0); if (L.length < 3) return; const avg = L.reduce((a, b) => a + b, 0) / L.length; if (avg >= 20 && r.inc < avg * 0.7) low.push(`${nice(r.n)} −${Math.round((1 - r.inc / avg) * 100)}%`); });
        if (low.length) { await kvPut(env, ak, '1'); alerted = low.length; await hooks.note(env, co, { t: `⚠ Remittance: ${low.length} branch${low.length > 1 ? 'es' : ''} under average`, b: `${d.slice(8)}/${d.slice(5, 7)}: ${low.slice(0, 6).join(' · ')}`, k: 'remit', href: `remit.html?d=${d}` }); if (hooks.push) await hooks.push(co); } } } catch (e) {}
    return J({ ok: true, d, alerted });
  }
  if (b.act === 'ai-read' || b.act === 'ai-note' || b.act === 'ai-ask') {
    if (!(await aiQuota(env, co))) return J({ error: 'The AI limit for today is reached (80). Try tomorrow.' }, 429);
    try {
      if (b.act === 'ai-read') {
        const img = String(b.img || ''); if (!/^data:image\/(png|jpe?g|webp);base64,/.test(img) || img.length > 4.5e6) return J({ error: 'Send a PNG or JPG picture (under 3 MB)' }, 400);
        const prompt = 'This is a picture of a "Remittance Summary" report. Read the table exactly. Return ONLY JSON, no other text: {"date":"YYYY-MM-DD, the FROM date of the line For the period from","to":"YYYY-MM-DD, the TO date of that line","rows":[{"n":"branch name as written","tr":0,"fx":0,"lcy":0,"bank":0,"comm":0,"exv":0,"vat":0,"inc":0,"tot":0}],"grand":{"tr":0,"fx":0,"lcy":0,"bank":0,"comm":0,"exv":0,"vat":0,"inc":0,"tot":0}}. Columns in order: No Of Trans=tr, Fx Amount=fx, Lcy Amount=lcy, Bank Charges=bank, Comm. Amount=comm, Ex.Var=exv, VAT=vat, Total Income=inc, Total Amount=tot. Numbers without thousands commas, keep all decimals. One row per branch; a name on two lines is one name. Put the Grand Total line in "grand", not in rows.';
        const r = await aiRun(env, VISION, { messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: img } }] }], max_tokens: 4000, temperature: 0 });
        const j = jsonIn(r.text); if (!j || !Array.isArray(j.rows) || !j.rows.length) return J({ error: 'The AI could not read a table from this picture. Try a clearer, straight picture.', raw: r.text.slice(0, 300) }, 422);
        const g = j.grand && typeof j.grand === 'object' ? clean([{ n: 'g', ...j.grand }])[0] : null;
        return J({ rows: clean(j.rows), grand: g, d: DAY.test(j.date || '') ? j.date : '', to: DAY.test(j.to || '') ? j.to : '', model: r.model });
      }
      if (b.act === 'ai-note') {
        const ar = b.lang !== 'en';
        if (b.p) {   // a period
          const id = String(b.p), ids = P(await kvGet(env, `x:rem:pidx:${co}`), []); const cur = PID.test(id) ? await perOf(env, co, id) : null; if (!cur) return J({ error: 'No such period' }, 404);
          const c = cmpFor(cur, id, ids), cv = c ? await perOf(env, co, c.id) : null, S = sum(cur.rows), days = spanOf(cur.from, cur.to);
          const sys = ar ? 'أنت محلل مالي في شركة صرافة وحوالات في الكويت. تكتب للمدير العام تحليل قصير لفترة بالعربي الفصيح البسيط. استخدم الأرقام الموجودة فقط ولا تخترع أرقام أو أسباب أكيدة؛ إذا ذكرت سبب محتمل قل "ممكن". العملة د.ك بثلاث خانات عشرية.' : 'You are a financial analyst at a money exchange and remittance company in Kuwait, writing a short brief on a period for the general manager. Use only the numbers given; do not invent numbers or certain causes; say "possibly" for a likely reason. Currency KWD with 3 decimals.';
          const ask = (ar ? 'اكتب 6 إلى 8 نقاط قصيرة (كل نقطة سطر يبدأ بـ •): الصورة العامة للفترة ومتوسط اليوم، المقارنة مع الفترة الثانية إن وجدت (على متوسط اليوم إذا عدد الأيام مختلف)، ترتيب الفروع وأبرز صعود ونزول، الهامش ومصدر الدخل (فرق العملة والعمولة)، الفروع اللي دخلها للحوالة ضعيف، وتوصيتين عمليتين. بدون مقدمة وبدون عنوان.' : 'Write 6 to 8 short bullet points (each a line starting with •): the overall picture and the average per day, the comparison with the other period if given (per day if the day counts differ), branch ranking and the biggest rises and falls, margin and income source (exchange difference vs commission), branches with weak income per transaction, and two practical recommendations. No intro, no title.')
            + `\n\nPeriod ${cur.from} to ${cur.to} (${days} days): transactions ${S.tr}, amount ${Math.round(S.lcy)} KWD, income ${r3(S.inc)} (exchange diff ${r3(S.exv)}, commission ${r3(S.comm)}), bank charges ${r3(S.bank)}.\n\nperiod,branch,transactions,kwd_amount,commission,exchange_diff,income\n${csvOf(cur.from + '..' + cur.to, cur.rows)}`
            + (cv ? `\n\nComparison period ${cv.from} to ${cv.to} (${spanOf(cv.from, cv.to)} days), same columns:\n${csvOf(cv.from + '..' + cv.to, cv.rows)}` : '\n\n(No other period saved to compare with.)');
          const r = await aiRun(env, TEXT, { messages: [{ role: 'system', content: sys }, { role: 'user', content: ask }], max_tokens: 1000, temperature: 0.2 });
          const text = r.text.replace(/\*\*/g, '').trim().slice(0, 4000); await kvPut(env, `x:rem:ai:${co}:p:${id}:${ar ? 'ar' : 'en'}`, { text, at: new Date().toISOString(), model: r.model }); return J({ text, model: r.model });
        }
        const d = String(b.d || ''); const cur = await dayOf(env, co, d); if (!cur) return J({ error: 'No report for this day' }, 404);
        const older = idx.filter((x) => x < d).sort().reverse().slice(0, 7), H = []; for (const x of older) { const v = await dayOf(env, co, x); if (v) H.push(csvOf(x, v.rows)); }
        const S = sum(cur.rows), sys = ar ? 'أنت محلل مالي في شركة صرافة وحوالات في الكويت. تكتب للمدير العام ملخص يومي قصير بالعربي الفصيح البسيط. استخدم الأرقام الموجودة فقط ولا تخترع أرقام أو أسباب أكيدة؛ إذا ذكرت سبب محتمل قل "ممكن". العملة د.ك بثلاث خانات عشرية.' : 'You are a financial analyst at a money exchange and remittance company in Kuwait, writing a short daily brief for the general manager. Use only the numbers given; do not invent numbers or certain causes; say "possibly" for a likely reason. Currency KWD with 3 decimals.';
        const ask = (ar ? 'اكتب 5 إلى 7 نقاط قصيرة (كل نقطة سطر يبدأ بـ •): الصورة العامة لليوم مقارنة بالأيام اللي قبله، أبرز الفروع صعوداً ونزولاً، الهامش ومصدر الدخل (فرق العملة والعمولة)، أي شي يحتاج انتباه، وتوصية أو ثنتين عملية. بدون مقدمة وبدون عنوان.' : 'Write 5 to 7 short bullet points (each a line starting with •): the overall picture vs previous days, the branches that rose and fell most, margin and income source (exchange difference vs commission), anything that needs attention, and one or two practical recommendations. No intro, no title.')
          + `\n\nToday ${d}: transactions ${S.tr}, amount ${Math.round(S.lcy)} KWD, income ${r3(S.inc)} (exchange diff ${r3(S.exv)}, commission ${r3(S.comm)}), bank charges ${r3(S.bank)}.\n\ndate,branch,transactions,kwd_amount,commission,exchange_diff,income\n${csvOf(d, cur.rows)}${H.length ? '\n\nPrevious days (same columns):\n' + H.join('\n') : '\n\n(No previous days saved yet.)'}`;
        const r = await aiRun(env, TEXT, { messages: [{ role: 'system', content: sys }, { role: 'user', content: ask }], max_tokens: 900, temperature: 0.2 });
        const text = r.text.replace(/\*\*/g, '').trim().slice(0, 4000); await kvPut(env, `x:rem:ai:${co}:${d}:${ar ? 'ar' : 'en'}`, { text, at: new Date().toISOString(), model: r.model });
        return J({ text, model: r.model });
      }
      // ai-ask: answer a question from the last 62 saved days
      const q = String(b.q || '').trim().slice(0, 400); if (q.length < 3) return J({ error: 'Write a question' }, 400);
      const days = idx.slice(0, 62).sort(), L = []; for (const x of days) { const v = await dayOf(env, co, x); if (v) L.push(csvOf(x, v.rows)); }
      if (!L.length) return J({ error: 'No saved days yet' }, 400);
      const sys = 'You answer questions about the daily remittance results of a money exchange company in Kuwait, using ONLY the CSV data given (one row per branch per day; amounts in KWD). Work the numbers out carefully, give the figures you used, and say plainly if the data cannot answer. Answer in the language of the question (Arabic question → Arabic answer). Keep it short. Today is ' + kwDay() + '.';
      const r = await aiRun(env, TEXT, { messages: [{ role: 'system', content: sys }, { role: 'user', content: `date,branch,transactions,kwd_amount,commission,exchange_diff,income\n${L.join('\n')}\n\nQuestion: ${q}` }], max_tokens: 900, temperature: 0.1 });
      return J({ text: r.text.replace(/\*\*/g, '').trim().slice(0, 4000), model: r.model, days: L.length });
    } catch (e) { return J({ error: String(e.message || e).slice(0, 500) }, 502); }
  }
  if (b.act === 'savep') {
    const from = String(b.from || ''), to = String(b.to || ''); if (!DAY.test(from) || !DAY.test(to) || to < from || to > kwDay(Date.now() + 864e5) || spanOf(from, to) > 400) return J({ error: 'Pick a valid period (up to 400 days)' }, 400);
    const rows = clean(b.rows); if (!rows.length) return J({ error: 'No branch rows' }, 400);
    const names = new Set(); for (const r of rows) { if (names.has(r.n)) return J({ error: `"${r.n}" is listed twice` }, 400); names.add(r.n); }
    const id = `${from}_${to}`, ids = P(await kvGet(env, `x:rem:pidx:${co}`), []);
    const cmp = PID.test(String(b.cmp || '')) && b.cmp !== id && ids.includes(b.cmp) ? b.cmp : undefined;
    await kvPut(env, `x:rem:per:${co}:${id}`, { from, to, rows, at: new Date().toISOString(), by: String(me.name || me.u).slice(0, 60), ...(cmp ? { cmp } : {}) });
    if (!ids.includes(id)) { ids.push(id); ids.sort().reverse(); await kvPut(env, `x:rem:pidx:${co}`, ids.slice(0, 500)); }
    await kvDel(env, `x:rem:ai:${co}:p:${id}:ar`); await kvDel(env, `x:rem:ai:${co}:p:${id}:en`); return J({ ok: true, id });
  }
  if (b.act === 'delp') {
    const id = String(b.id || ''); if (!PID.test(id)) return J({ error: 'Bad period' }, 400); const ids = P(await kvGet(env, `x:rem:pidx:${co}`), []);
    { const v = P(await kvGet(env, `x:rem:per:${co}:${id}`), null); await binPut(env, co, me, 'finance', `Finance period ${v ? String(v.from).split('-').reverse().map((x, i) => (i === 2 ? x.slice(2) : x)).join('/') + ' – ' + String(v.to).split('-').reverse().map((x, i) => (i === 2 ? x.slice(2) : x)).join('/') : id}`, { keys: [`x:rem:per:${co}:${id}`, `x:rem:ai:${co}:p:${id}:ar`, `x:rem:ai:${co}:p:${id}:en`], lists: [{ k: `x:rem:pidx:${co}`, item: id }] }); }
    await kvDel(env, `x:rem:per:${co}:${id}`); await kvDel(env, `x:rem:ai:${co}:p:${id}:ar`); await kvDel(env, `x:rem:ai:${co}:p:${id}:en`); await kvPut(env, `x:rem:pidx:${co}`, ids.filter((x) => x !== id)); return J({ ok: true });
  }
  if (b.act === 'targets') {
    const m = String(b.m || ''); if (!MON.test(m)) return J({ error: 'Bad month' }, 400);
    const o = {}; Object.entries(b.t && typeof b.t === 'object' ? b.t : {}).slice(0, 80).forEach(([n, v]) => { const x = +v; n = String(n).replace(/\s+/g, ' ').trim().slice(0, 60); if (n && Number.isFinite(x) && x > 0) o[n] = r3(x); });
    await kvPut(env, `x:rem:tg:${co}:${m}`, o); return J({ ok: true, n: Object.keys(o).length });
  }
  if (b.act === 'cfg') {
    const c = { rem: !!b.rem, alert: !!b.alert, week: !!b.week, hour: Math.min(20, Math.max(8, Math.round(+b.hour || 11))) };
    await kvPut(env, `x:rem:cfg:${co}`, c); return J({ ok: true, cfg: c });
  }
  if (b.act === 'del') {
    const d = String(b.d || ''); if (!DAY.test(d)) return J({ error: 'Bad date' }, 400);
    await binPut(env, co, me, 'finance', `Finance day report ${String(d).split('-').reverse().map((x, i) => (i === 2 ? x.slice(2) : x)).join('/')}`, { keys: [`x:rem:${co}:${d}`, `x:rem:ai:${co}:${d}:ar`, `x:rem:ai:${co}:${d}:en`], lists: [{ k: `x:rem:idx:${co}`, item: d }] });
    await kvDel(env, `x:rem:${co}:${d}`); await kvDel(env, `x:rem:ai:${co}:${d}:ar`); await kvDel(env, `x:rem:ai:${co}:${d}:en`); await kvPut(env, `x:rem:idx:${co}`, idx.filter((x) => x !== d)); return J({ ok: true });
  }
  return J({ error: 'Unknown' }, 400);
}

// ⏰ yesterday's report not entered by the set hour → remind the admins (once a day);
// 🗓 Sunday after 9 AM → last week's report is ready; 📅 on the 1st → last month's
export async function remitTick(env, note, push) {
  const k = new Date(Date.now() + 3 * 3600e3), today = kwDay(), yest = addDays(today, -1);
  const { results: R0 } = await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE 'x:rem:idx:%'").all();
  for (const r of R0 || []) { const co = r.k.slice(10), idx = P(r.v, []); if (!idx.length) continue; const cfg = await cfgOf(env, co);
    if (cfg.rem && k.getUTCHours() >= cfg.hour && k.getUTCHours() < 23 && !idx.includes(yest) && (await kvGet(env, `x:rem:rm:${co}`)) !== today) {
      await kvPut(env, `x:rem:rm:${co}`, today); await note(env, co, { t: '⏰ Remittance report not entered', b: `${yest.slice(8)}/${yest.slice(5, 7)} (yesterday) is still missing.`, k: 'remit', href: 'remit.html' }); if (push) await push(co); }
    const lw = addDays(weekStart(today), -7);
    if (cfg.week && k.getUTCDay() === 0 && k.getUTCHours() >= 9 && (await kvGet(env, `x:rem:wk:${co}`)) !== lw) { await kvPut(env, `x:rem:wk:${co}`, lw);
      const L = await daysIn(env, co, idx, lw, addDays(lw, 6)); if (L.length) { const S = sum(L.flatMap((x) => x.rows)); await note(env, co, { t: '🗓 Remittance weekly report ready', b: `${lw.slice(8)}/${lw.slice(5, 7)} – ${addDays(lw, 6).slice(8)}/${addDays(lw, 6).slice(5, 7)}: ${L.length} days · income ${r3(S.inc).toFixed(3)} KWD`, k: 'remit', href: `remit.html?w=${lw}` }); } } }
  if (k.getUTCDate() !== 1 || k.getUTCHours() < 9) return;
  const pm = new Date(Date.parse(kwDay().slice(0, 8) + '01T00:00:00Z') - 864e5).toISOString().slice(0, 7);
  const { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'x:rem:idx:%'").all();
  for (const r of results || []) { const co = r.k.slice(10), mk = `x:rem:mn:${co}`; if ((await kvGet(env, mk)) === pm) continue; await kvPut(env, mk, pm);
    const idx = await idxOf(env, co), days = idx.filter((d) => d.startsWith(pm)); if (!days.length) continue;
    const L = []; for (const d of days) { const x = await dayOf(env, co, d); if (x) L.push(...x.rows); } const S = sum(L);
    await note(env, co, { t: '📅 Remittance month report ready', b: `${pm.slice(5)}/${pm.slice(2, 4)}: ${days.length} days · ${S.tr} transactions · income ${r3(S.inc).toFixed(3)} KWD`, k: 'remit', href: `remit.html?m=${pm}` }); }
}
