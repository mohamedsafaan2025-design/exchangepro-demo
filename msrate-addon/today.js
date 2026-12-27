// ☀️ "Today across the system" for the Admin desk, and 💾 the weekly backup (one Excel file, admins only).
import { corpToday } from './corp.js';
import { corpExpiring, corpInactive } from './corpreg.js';
import { healthApi } from './site.js';
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch (e) { return d; } };
async function kvGet(env, k) { const r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first(); return r ? r.v : null; }
async function kvPut(env, k, v) { await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run(); }
const safe = async (p, d) => { try { return await p; } catch (e) { return d; } };
const one = async (env, sql, ...a) => safe(env.DB.prepare(sql).bind(...a).first(), null);

export async function todayApi(req, env, me) {
  if (!me.admin) return json({ error: 'Admins only' }, 403);
  const co = me.co, now = Date.now();
  const [corp, exp, idle, late, wait, cases, ral, health] = await Promise.all([
    safe(corpToday(env, co), null), safe(corpExpiring(env, co, 30), []), safe(corpInactive(env, co, 30), []),
    one(env, `SELECT COUNT(*) n FROM ibx_conv WHERE co=? AND done=0 AND last_dir='in' AND last_at < ? AND last_at > ? AND cid NOT LIKE '%@g.us'`, co, now - 15 * 60e3, now - 3 * 864e5),
    one(env, `SELECT COUNT(*) n FROM ibx_conv WHERE co=? AND done=0 AND last_dir='in' AND cid NOT LIKE '%@g.us' AND last_at > ?`, co, now - 3 * 864e5),
    one(env, `SELECT SUM(CASE WHEN st<>'done' THEN 1 ELSE 0 END) open, SUM(CASE WHEN st<>'done' AND due IS NOT NULL AND due < ? THEN 1 ELSE 0 END) late FROM cc_case WHERE co=?`, now, co),
    one(env, `SELECT COUNT(*) n FROM cc_ral WHERE co=? AND st='hit'`, co),
    safe(healthApi(req, env, me).then((r) => r.json()), null)
  ]);
  const bad = health && Array.isArray(health.list) ? health.list.filter((x) => x.st === 'bad' || x.st === 'warn' || x.ok === false).map((x) => x.t || x.name || x.k).slice(0, 6) : [];
  return json({
    corp: corp && { loss: corp.loss, margins: corp.margins, quotesWaiting: corp.quotesWaiting, requests: corp.requests, savedAt: corp.savedAt },
    corpDocs: exp.slice(0, 8).map((x) => ({ name: x.name, doc: x.en || x.doc, exp: x.exp, days: x.days })), corpIdle: idle.length,
    care: { late: (late && late.n) || 0, waiting: (wait && wait.n) || 0, cases: (cases && cases.open) || 0, casesLate: (cases && cases.late) || 0, rateAlerts: (ral && ral.n) || 0 },
    health: bad, backupAt: +(await kvGet(env, `x:bk:${co}`)) || 0
  });
}

// ---------- 💾 backup: one Excel file (SpreadsheetML, opens in Excel) ----------
const X = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
function sheet(name, head, rows) {
  const cell = (v) => (typeof v === 'number' && isFinite(v) ? `<Cell><Data ss:Type="Number">${v}</Data></Cell>` : `<Cell><Data ss:Type="String">${X(v)}</Data></Cell>`);
  return `<Worksheet ss:Name="${X(name).slice(0, 31)}"><Table><Row>${head.map((h) => `<Cell ss:StyleID="h"><Data ss:Type="String">${X(h)}</Data></Cell>`).join('')}</Row>${rows.map((r) => `<Row>${r.map(cell).join('')}</Row>`).join('')}</Table></Worksheet>`;
}
const day = (t) => (t ? new Date(+t + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '');
export async function backupApi(req, env, me) {
  if (!me.admin) return json({ error: 'Admins only' }, 403);
  const co = me.co, all = async (sql, ...a) => ((await safe(env.DB.prepare(sql).bind(...a).all(), { results: [] })).results || []);
  const brs = pj(await kvGet(env, `co:${co}:branches`), []), brName = (id) => ((Array.isArray(brs) ? brs : []).find((b) => b.id === id) || {}).name || id || '';
  const emps = await all('SELECT id, code, name, br, job, phone, act, at FROM stf_emp WHERE co=? ORDER BY br, ord, name', co);
  const prof = Object.fromEntries((await all('SELECT e, v FROM stf_prof WHERE co=?', co)).map((r) => [r.e, pj(r.v, {})]));
  const m0 = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 7);
  const sched = await all(`SELECT e, d, s, t, s2, t2, off, n FROM stf_sched WHERE co=? AND d >= ? ORDER BY d, e`, co, m0 + '-01');
  const regs = pj(await kvGet(env, `x:corp:regs:${co}`), []), corp = pj(await kvGet(env, `x:corp:${co}`), {}), rl = pj(await kvGet(env, `co:${co}:ratelist`), {}), Q = pj(await kvGet(env, `x:corp:q:${co}`), []);
  const conv = await all(`SELECT name, wname, phone, ch, last_at, who FROM ibx_conv WHERE co=? AND cid NOT LIKE '%@g.us' ORDER BY last_at DESC LIMIT 5000`, co);
  const enm = Object.fromEntries(emps.map((e) => [e.id, e.name]));
  const xml = `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="h"><Font ss:Bold="1"/><Interior ss:Color="#DCE6F8" ss:Pattern="Solid"/></Style></Styles>`
    + sheet('Staff', ['Code', 'Name', 'Branch', 'Job', 'Phone', 'Active', 'Nationality', 'Gender', 'Civil ID ends', 'Passport ends'], emps.map((e) => { const p = prof[e.id] || {}; return [e.code, e.name, brName(e.br), e.job, e.phone, e.act ? 'Yes' : 'No', p.nat || '', p.gender || '', p.cidExp || p.civilExp || '', p.ppExp || p.passExp || '']; }))
    + sheet('Schedule this month', ['Date', 'Employee', 'From', 'To', 'From 2', 'To 2', 'Off', 'Note'], sched.map((s) => [s.d, enm[s.e] || s.e, s.s, s.t, s.s2, s.t2, s.off ? 'Off' : '', s.n]))
    + sheet('Companies', ['Name', 'Status', 'Type', 'Contact', 'Phone', 'Email', 'Authorized'], (Array.isArray(regs) ? regs : []).map((r) => [r.name, r.st, r.type, r.contact || '', r.phone || '', r.email || '', r.auth && r.auth.at ? String(r.auth.at).slice(0, 10) : '']))
    + sheet('Corporate prices', ['Currency', 'Price (KWD per unit)', 'Margin sell (fils)', 'On', 'Note'], (corp.cur || []).map((x) => [x.c, x.sell ?? '', x.ms ?? 0, x.on === false ? 'No' : 'Yes', x.note || '']))
    + sheet('Corporate quotes', ['Date', 'Company', 'Currency', 'Amount', 'Rate', 'Status'], (Array.isArray(Q) ? Q : []).slice(0, 3000).map((q) => [String(q.at || '').slice(0, 16).replace('T', ' '), q.company || '', q.c || '', +q.amt || 0, q.rate ?? q.sell ?? '', q.st || '']))
    + sheet('Rate list', ['Currency', 'Agent', 'Up to', 'From', 'To', 'Commission', 'Unit', 'Note'], (rl.list || []).flatMap((r) => (r.tiers && r.tiers.length ? r.tiers : [{}]).map((x) => [r.cur, x.agent || '', x.upTo || '', x.from || '', x.to || '', x.comm || '', x.unit || '', x.note || r.note || ''])))
    + sheet('Customers', ['Name', 'Phone', 'Channel', 'Last message', 'Owner'], conv.map((c) => [c.name || c.wname || '', c.phone || '', c.ch, day(c.last_at), c.who || '']))
    + '</Workbook>';
  await kvPut(env, `x:bk:${co}`, String(Date.now()));
  const d = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  return new Response(xml, { headers: { 'Content-Type': 'application/vnd.ms-excel; charset=utf-8', 'Content-Disposition': `attachment; filename="ms-nextora-backup-${d}.xls"`, 'Cache-Control': 'no-store' } });
}
// Sunday 10:00 Kuwait: remind the admins to download the weekly backup (once a week; uses the morning-summary channel)
export async function backupTick(env, co, push) {
  const kw = new Date(Date.now() + 3 * 3600e3); if (kw.getUTCDay() !== 0 || kw.getUTCHours() !== 10) return;
  const wk = kw.toISOString().slice(0, 10), k = `x:bk:rem:${co}`; if ((await kvGet(env, k)) === wk) return; await kvPut(env, k, wk);
  const last = +(await kvGet(env, `x:bk:${co}`)) || 0;
  await kvPut(env, `x:cc:callalert:${co}`, { ...pj(await kvGet(env, `x:cc:callalert:${co}`), {}), last: { id: 'bk' + Date.now(), at: new Date().toISOString(), t: '💾 Weekly backup', b: (last ? `Last one ${day(last).slice(0, 10)}. ` : '') + 'Open Admin desk → Download backup (one Excel file).' } });
  if (push) await push(co).catch(() => {});
}
