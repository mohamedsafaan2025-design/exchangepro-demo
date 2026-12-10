// Phase 5 routes: reports and the admin dashboard (read-only)
import { fail, json, now, need, kvGet, permsOf, on } from './core.js';

const s = (x, n = 120) => String(x ?? '').trim().slice(0, n);
const r3 = (x) => Math.round((x || 0) * 1000) / 1000;
const kwToday = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const dayStart = (d) => Date.parse(`${d}T00:00:00+03:00`);
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const addDays = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const KDAY = "strftime('%Y-%m-%d', at/1000 + 10800, 'unixepoch')";
const has = (ctx, p) => permsOf(ctx.user).includes(p);
const safe = (p) => p.then((r) => r).catch(() => ({ results: [] }));
const safe1 = (p) => p.catch(() => null);

function range(ctx) {
  const p = ctx.url.searchParams;
  const t = kwToday();
  const from = validDate(p.get('from') || '') ? p.get('from') : t.slice(0, 8) + '01';
  const to = validDate(p.get('to') || '') ? p.get('to') : t;
  if (to < from) fail(400, 'نطاق التاريخ غير صالح');
  if (Date.parse(to) - Date.parse(from) > 400 * 86400000) fail(400, 'أقصى مدة للتقرير 400 يوم');
  return { from, to, a: dayStart(from), b: dayStart(to) + 86400000 };
}
async function limits(ctx) {
  const c = (await kvGet(ctx.env, `v2:co:${ctx.co}:xcfg`)) || {};
  return { perTxn: 3000, daily: 5000, monthly: 20000, declAbove: 1000, ...(c.limits || {}) };
}
async function userNames(ctx) {
  const r = await ctx.env.DB.prepare('SELECT u, name FROM v2_users WHERE co=?').bind(ctx.co).all();
  return Object.fromEntries(r.results.map((x) => [x.u, x.name]));
}

// ---------- transfers & exchange ----------
on('GET', '/api/rep/overview', async (ctx) => {
  need(ctx, 'rep.view');
  const { from, to, a, b } = range(ctx);
  const DB = ctx.env.DB, A = [ctx.co, a, b];
  const W = "co=? AND at>=? AND at<? AND st='done'";
  const q = (sql) => safe(DB.prepare(sql).bind(...A).all());
  const [tot, cancelled, byDay, byCur, byCountry, byPurpose, byUser, byPay, byAgent, fx, names] = await Promise.all([
    safe1(DB.prepare(`SELECT COUNT(*) n, SUM(kwd) kwd, SUM(fee) fee, SUM(total) total, COUNT(DISTINCT cust) custs, SUM(override IS NOT NULL) overrides FROM v2_transfers WHERE ${W}`).bind(...A).first()),
    safe1(DB.prepare("SELECT COUNT(*) n, SUM(kwd) kwd FROM v2_transfers WHERE co=? AND at>=? AND at<? AND st='cancelled'").bind(...A).first()),
    q(`SELECT ${KDAY} d, COUNT(*) n, SUM(kwd) kwd, SUM(fee) fee FROM v2_transfers WHERE ${W} GROUP BY d ORDER BY d`),
    q(`SELECT cur k, COUNT(*) n, SUM(fc) fc, SUM(kwd) kwd, SUM(fee) fee, AVG(rate) rate FROM v2_transfers WHERE ${W} GROUP BY cur ORDER BY kwd DESC`),
    q(`SELECT COALESCE(NULLIF(json_extract(snap,'$.ben.country'),''),'غير محدد') k, COUNT(*) n, SUM(kwd) kwd FROM v2_transfers WHERE ${W} GROUP BY k ORDER BY kwd DESC`),
    q(`SELECT COALESCE(NULLIF(purpose,''),'غير محدد') k, COUNT(*) n, SUM(kwd) kwd FROM v2_transfers WHERE ${W} GROUP BY k ORDER BY kwd DESC`),
    q(`SELECT "by" k, COUNT(*) n, SUM(kwd) kwd, SUM(fee) fee FROM v2_transfers WHERE ${W} GROUP BY k ORDER BY kwd DESC`),
    q(`SELECT COALESCE(NULLIF(pay,''),'غير محدد') k, COUNT(*) n, SUM(total) kwd FROM v2_transfers WHERE ${W} GROUP BY k ORDER BY kwd DESC`),
    q(`SELECT COALESCE(NULLIF(agent,''),'-') k, cur, COUNT(*) n, SUM(fc) fc, SUM(kwd) kwd FROM v2_transfers WHERE ${W} GROUP BY k, cur ORDER BY kwd DESC`),
    q(`SELECT kind, cur k, COUNT(*) n, SUM(fc) fc, SUM(kwd) kwd FROM v2_fx WHERE ${W} GROUP BY kind, cur ORDER BY kwd DESC`),
    userNames(ctx),
  ]);
  const t = tot || {};
  return json({
    from, to,
    totals: { n: t.n || 0, kwd: r3(t.kwd), fee: r3(t.fee), total: r3(t.total), custs: t.custs || 0, overrides: t.overrides || 0, avg: t.n ? r3(t.kwd / t.n) : 0,
      cancelled: cancelled?.n || 0, cancelledKwd: r3(cancelled?.kwd) },
    byDay: byDay.results, byCur: byCur.results, byCountry: byCountry.results, byPurpose: byPurpose.results,
    byUser: byUser.results.map((x) => ({ ...x, name: names[x.k] || x.k })), byPay: byPay.results, byAgent: byAgent.results, fx: fx.results,
  });
});

// ---------- customers ----------
on('GET', '/api/rep/customers', async (ctx) => {
  need(ctx, 'rep.view');
  const { from, to, a, b } = range(ctx);
  const DB = ctx.env.DB;
  const t = kwToday(), soon = addDays(t, 30), m0 = dayStart(t.slice(0, 8) + '01');
  const L = await limits(ctx);
  const [nw, top, near, expired, expSoon, risk, total] = await Promise.all([
    safe1(DB.prepare('SELECT COUNT(*) n FROM v2_customers WHERE co=? AND at>=? AND at<?').bind(ctx.co, a, b).first()),
    safe(DB.prepare(`SELECT c.id, c.name, c.nat, COUNT(*) n, SUM(t.kwd) kwd, MAX(t.at) last FROM v2_transfers t JOIN v2_customers c ON c.co=t.co AND c.id=t.cust
      WHERE t.co=? AND t.at>=? AND t.at<? AND t.st='done' GROUP BY c.id ORDER BY kwd DESC LIMIT 20`).bind(ctx.co, a, b).all()),
    safe(DB.prepare(`SELECT c.id, c.name, SUM(t.kwd) used FROM v2_transfers t JOIN v2_customers c ON c.co=t.co AND c.id=t.cust
      WHERE t.co=? AND t.at>=? AND t.st='done' GROUP BY c.id HAVING used >= ? ORDER BY used DESC LIMIT 50`).bind(ctx.co, m0, L.monthly * 0.8).all()),
    safe(DB.prepare("SELECT id, name, id_exp, phone FROM v2_customers WHERE co=? AND active=1 AND id_exp<>'' AND id_exp<? ORDER BY id_exp DESC LIMIT 100").bind(ctx.co, t).all()),
    safe(DB.prepare("SELECT id, name, id_exp, phone FROM v2_customers WHERE co=? AND active=1 AND id_exp>=? AND id_exp<=? ORDER BY id_exp LIMIT 100").bind(ctx.co, t, soon).all()),
    safe(DB.prepare("SELECT id, name, risk, nat FROM v2_customers WHERE co=? AND active=1 AND risk IN ('medium','high') ORDER BY risk DESC, name LIMIT 100").bind(ctx.co).all()),
    safe1(DB.prepare('SELECT COUNT(*) n, SUM(active=1) act FROM v2_customers WHERE co=?').bind(ctx.co).first()),
  ]);
  return json({
    from, to, monthly: L.monthly, total: total?.n || 0, active: total?.act || 0, newCount: nw?.n || 0,
    top: top.results, nearLimit: near.results.map((x) => ({ ...x, pct: Math.round((x.used / L.monthly) * 100) })),
    expired: expired.results, expiring: expSoon.results, risk: risk.results,
  });
});

// ---------- compliance ----------
on('GET', '/api/rep/compliance', async (ctx) => {
  need(ctx, 'rep.view');
  const { from, to, a, b } = range(ctx);
  const DB = ctx.env.DB, A = [ctx.co, a, b];
  const L = await limits(ctx);
  const W = "t.co=? AND t.at>=? AND t.at<? AND t.st='done'";
  const [ovr, high, multi, manyBen, sharedBen] = await Promise.all([
    safe(DB.prepare(`SELECT t.id, t.at, t.kwd, t.cur, t.fc, t."by", t.override, json_extract(t.snap,'$.cust.name') cname FROM v2_transfers t WHERE ${W} AND t.override IS NOT NULL ORDER BY t.at DESC LIMIT 200`).bind(...A).all()),
    safe(DB.prepare(`SELECT t.id, t.at, t.kwd, t.cur, t.fc, t.purpose, t.src, json_extract(t.snap,'$.cust.name') cname, json_extract(t.snap,'$.ben.name') bname FROM v2_transfers t WHERE ${W} AND t.kwd>=? ORDER BY t.kwd DESC LIMIT 200`).bind(...A, L.declAbove).all()),
    safe(DB.prepare(`SELECT t.cust, json_extract(t.snap,'$.cust.name') cname, strftime('%Y-%m-%d', t.at/1000 + 10800, 'unixepoch') d, COUNT(*) n, SUM(t.kwd) kwd
      FROM v2_transfers t WHERE ${W} GROUP BY t.cust, d HAVING n>=3 OR kwd>=? ORDER BY kwd DESC LIMIT 100`).bind(...A, L.daily * 0.9).all()),
    safe(DB.prepare(`SELECT t.cust, json_extract(t.snap,'$.cust.name') cname, COUNT(DISTINCT t.ben) bens, COUNT(*) n, SUM(t.kwd) kwd
      FROM v2_transfers t WHERE ${W} GROUP BY t.cust HAVING bens>=4 ORDER BY bens DESC LIMIT 100`).bind(...A).all()),
    safe(DB.prepare(`SELECT json_extract(t.snap,'$.ben.name') bname, json_extract(t.snap,'$.ben.acct') acct, json_extract(t.snap,'$.ben.country') country,
      COUNT(DISTINCT t.cust) senders, COUNT(*) n, SUM(t.kwd) kwd FROM v2_transfers t WHERE ${W} AND COALESCE(json_extract(t.snap,'$.ben.acct'),'')<>''
      GROUP BY acct HAVING senders>=3 ORDER BY senders DESC LIMIT 100`).bind(...A).all()),
  ]);
  return json({
    from, to, limits: L,
    overrides: ovr.results.map((x) => { let o = {}; try { o = JSON.parse(x.override); } catch {} return { ...x, override: undefined, reason: o.reason || '', approver: o.by || '' }; }),
    highValue: high.results, multiDay: multi.results, manyBen: manyBen.results, sharedBen: sharedBen.results,
  });
});

// ---------- performance (existing stf_perf / stf_bperf) ----------
on('GET', '/api/rep/perf', async (ctx) => {
  need(ctx, 'rep.view');
  const DB = ctx.env.DB;
  const months = await safe(DB.prepare('SELECT DISTINCT m FROM stf_perf WHERE co=? UNION SELECT DISTINCT m FROM stf_bperf WHERE co=? ORDER BY m DESC').bind(ctx.co, ctx.co).all());
  const ms = months.results.map((x) => x.m);
  const m = /^\d{4}-\d{2}$/.test(ctx.url.searchParams.get('m') || '') ? ctx.url.searchParams.get('m') : ms[0] || kwToday().slice(0, 7);
  const [emp, br, brs] = await Promise.all([
    safe(DB.prepare('SELECT p.e, e.name, e.br, p.trx, p.tgt, p.inc FROM stf_perf p LEFT JOIN stf_emp e ON e.co=p.co AND e.id=p.e WHERE p.co=? AND p.m=? ORDER BY p.trx DESC').bind(ctx.co, m).all()),
    safe(DB.prepare('SELECT br, trx, tgt, inc FROM stf_bperf WHERE co=? AND m=? ORDER BY trx DESC').bind(ctx.co, m).all()),
    kvGet(ctx.env, `co:${ctx.co}:branches`),
  ]);
  const bn = Object.fromEntries((brs || []).map((x) => [x.id, x.name]));
  const pct = (x) => (x.tgt ? Math.round((x.trx / x.tgt) * 100) : null);
  return json({
    m, months: ms,
    employees: emp.results.map((x) => ({ ...x, brName: bn[x.br] || x.br || '', pct: pct(x) })),
    branches: br.results.map((x) => ({ ...x, name: bn[x.br] || x.br, pct: pct(x) })),
  });
});

// ---------- HR ----------
on('GET', '/api/rep/hr', async (ctx) => {
  need(ctx, 'rep.view');
  const y = /^\d{4}$/.test(ctx.url.searchParams.get('y') || '') ? ctx.url.searchParams.get('y') : kwToday().slice(0, 4);
  const DB = ctx.env.DB;
  const [byBr, byJob, leaves, runs, brs] = await Promise.all([
    safe(DB.prepare('SELECT br, COUNT(*) n FROM stf_emp WHERE co=? AND act=1 GROUP BY br ORDER BY n DESC').bind(ctx.co).all()),
    safe(DB.prepare("SELECT COALESCE(NULLIF(job,''),'غير محدد') job, COUNT(*) n FROM stf_emp WHERE co=? AND act=1 GROUP BY 1 ORDER BY n DESC").bind(ctx.co).all()),
    safe(DB.prepare("SELECT k, COUNT(*) n, SUM(days) days FROM hr_leave WHERE co=? AND st='ok' AND substr(d1,1,4)=? GROUP BY k ORDER BY days DESC").bind(ctx.co, y).all()),
    safe(DB.prepare('SELECT m, v FROM hr_payrun WHERE co=? AND substr(m,1,4)=? ORDER BY m').bind(ctx.co, y).all()),
    kvGet(ctx.env, `co:${ctx.co}:branches`),
  ]);
  const bn = Object.fromEntries((brs || []).map((x) => [x.id, x.name]));
  const payroll = [];
  for (const r of runs.results) {
    try { const v = JSON.parse(r.v); if (v.st === 'final') payroll.push({ m: r.m, n: v.totals.n, gross: v.totals.gross, net: v.totals.net, ded: r3(v.totals.ded + v.totals.loanAmt + v.totals.unpaidAmt) }); } catch {}
  }
  return json({ y, byBranch: byBr.results.map((x) => ({ k: bn[x.br] || x.br || 'بدون فرع', n: x.n })), byJob: byJob.results, leaves: leaves.results, payroll,
    headcount: byBr.results.reduce((a, x) => a + x.n, 0) });
});

// ---------- inbox ----------
on('GET', '/api/rep/inbox', async (ctx) => {
  need(ctx, 'rep.view');
  const { from, to, a, b } = range(ctx);
  const DB = ctx.env.DB;
  const [byDay, byAgent, byCh, open] = await Promise.all([
    safe(DB.prepare(`SELECT ${KDAY} d, SUM(dir='in') inn, SUM(dir='out') outn FROM ibx_msg WHERE co=? AND at>=? AND at<? GROUP BY d ORDER BY d`).bind(ctx.co, a, b).all()),
    safe(DB.prepare(`SELECT COALESCE(NULLIF("by",''),'-') k, COUNT(*) n FROM ibx_msg WHERE co=? AND at>=? AND at<? AND dir='out' GROUP BY k ORDER BY n DESC`).bind(ctx.co, a, b).all()),
    safe(DB.prepare('SELECT c.ch k, COUNT(*) n, COUNT(DISTINCT m.cid) convs FROM ibx_msg m JOIN ibx_conv c ON c.co=m.co AND c.cid=m.cid WHERE m.co=? AND m.at>=? AND m.at<? AND m.dir=\'in\' GROUP BY c.ch ORDER BY n DESC').bind(ctx.co, a, b).all()),
    safe(DB.prepare("SELECT COALESCE(NULLIF(who,''),'-') k, SUM(done=0) open, SUM(done=0 AND last_dir='in') waiting FROM ibx_conv WHERE co=? AND (hid IS NULL OR hid=0) GROUP BY k ORDER BY open DESC").bind(ctx.co).all()),
  ]);
  return json({ from, to, byDay: byDay.results, byAgent: byAgent.results, byCh: byCh.results, open: open.results });
});

// ---------- admin dashboard ----------
on('GET', '/api/admin/dash', async (ctx) => {
  need(ctx, 'rep.view');
  const DB = ctx.env.DB;
  const t = kwToday(), y = addDays(t, -1), d14 = addDays(t, -13);
  const T0 = dayStart(t), Y0 = dayStart(y), D14 = dayStart(d14);
  const cfg = (await kvGet(ctx.env, 'ibx:cfg')) || {};
  const sla = (cfg.sla || 15) * 60000;
  const soon = addDays(t, 60);
  const day = (a, b) => safe1(DB.prepare("SELECT COUNT(*) n, SUM(kwd) kwd, SUM(fee) fee FROM v2_transfers WHERE co=? AND at>=? AND at<? AND st='done'").bind(ctx.co, a, b).first());
  const [today, yest, trend, curs, fxT, ovrT, custExp, ibxLate, ibxOpen, hrPend, hrReq, profs, users, audit] = await Promise.all([
    day(T0, T0 + 86400000), day(Y0, T0),
    safe(DB.prepare(`SELECT ${KDAY} d, COUNT(*) n, SUM(kwd) kwd FROM v2_transfers WHERE co=? AND at>=? AND st='done' GROUP BY d ORDER BY d`).bind(ctx.co, D14).all()),
    safe(DB.prepare("SELECT cur k, COUNT(*) n, SUM(kwd) kwd FROM v2_transfers WHERE co=? AND at>=? AND st='done' GROUP BY cur ORDER BY kwd DESC LIMIT 8").bind(ctx.co, T0).all()),
    safe1(DB.prepare("SELECT COUNT(*) n, SUM(CASE WHEN kind='sell' THEN kwd ELSE 0 END) sold, SUM(CASE WHEN kind='buy' THEN kwd ELSE 0 END) bought FROM v2_fx WHERE co=? AND at>=? AND st='done'").bind(ctx.co, T0).first()),
    safe1(DB.prepare("SELECT COUNT(*) n FROM v2_transfers WHERE co=? AND at>=? AND override IS NOT NULL").bind(ctx.co, T0).first()),
    safe1(DB.prepare("SELECT COUNT(*) n FROM v2_customers WHERE co=? AND active=1 AND id_exp<>'' AND id_exp<?").bind(ctx.co, t).first()),
    safe1(DB.prepare("SELECT COUNT(*) n FROM ibx_conv WHERE co=? AND done=0 AND last_dir='in' AND last_at<? AND (hid IS NULL OR hid=0)").bind(ctx.co, now() - sla).first()),
    safe1(DB.prepare('SELECT COUNT(*) n, SUM(unread>0) u FROM ibx_conv WHERE co=? AND done=0 AND (hid IS NULL OR hid=0)').bind(ctx.co).first()),
    safe1(DB.prepare("SELECT COUNT(*) n FROM hr_leave WHERE co=? AND st='pend'").bind(ctx.co).first()),
    safe1(DB.prepare("SELECT COUNT(*) n FROM hr_ereq WHERE co=? AND (st IS NULL OR st='' OR st='pend')").bind(ctx.co).first()),
    safe(DB.prepare('SELECT p.v FROM stf_prof p JOIN stf_emp e ON e.co=p.co AND e.id=p.e WHERE p.co=? AND e.act=1').bind(ctx.co).all()),
    safe(DB.prepare('SELECT u, name, role, last, active FROM v2_users WHERE co=? ORDER BY last DESC').bind(ctx.co).all()),
    safe(DB.prepare("SELECT COUNT(*) n FROM v2_audit WHERE co=? AND act='login.fail' AND at>=?").bind(ctx.co, T0).all()),
  ]);
  let hrExp = 0;
  for (const p of profs.results) { try { const v = JSON.parse(p.v); if ((v.civilExp && v.civilExp <= soon) || (v.passportExp && v.passportExp <= soon)) hrExp++; } catch {} }
  // fill missing days in the 14-day trend
  const tmap = Object.fromEntries(trend.results.map((x) => [x.d, x]));
  const days = [...Array(14)].map((_, i) => addDays(d14, i)).map((d) => ({ d, n: tmap[d]?.n || 0, kwd: r3(tmap[d]?.kwd) }));
  return json({
    today: { n: today?.n || 0, kwd: r3(today?.kwd), fee: r3(today?.fee) }, yesterday: { n: yest?.n || 0, kwd: r3(yest?.kwd), fee: r3(yest?.fee) },
    trend: days, curs: curs.results, fx: { n: fxT?.n || 0, sold: r3(fxT?.sold), bought: r3(fxT?.bought) },
    alerts: {
      overridesToday: ovrT?.n || 0, custExpired: custExp?.n || 0, ibxLate: ibxLate?.n || 0, ibxOpen: ibxOpen?.n || 0, ibxUnread: ibxOpen?.u || 0,
      hrPending: (hrPend?.n || 0) + (hrReq?.n || 0), hrExpiring: hrExp, loginFails: audit.results[0]?.n || 0,
    },
    users: users.results, sla: cfg.sla || 15,
    switches: { rates: ctx.env.RATES_WRITE_LIVE === '1', hr: ctx.env.HR_WRITE === '1', ibx: ctx.env.IBX_WRITE === '1' },
    show: { hr: has(ctx, 'hr.view'), ibx: has(ctx, 'ibx.view') },
  });
});
