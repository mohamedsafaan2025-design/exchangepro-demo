// Phase 3 routes: HR on the EXISTING tables (stf_emp, stf_att, stf_attm, stf_day, stf_pay, stf_prof, stf_doc, stf_hist,
// stf_perf, hr_leave, hr_bal, hr_ereq, hr_adj, hr_loan, hr_ot, hr_payrun) shared with the current site.
// Writes are only allowed when HR_WRITE = "1" (default "0" online, "1" on the laptop via .dev.vars).
import { fail, json, now, audit, body, need, kvGet, kvPut, permsOf, rand, on } from './core.js';

const s = (x, n = 120) => String(x ?? '').trim().slice(0, n);
const r3 = (x) => Math.round(x * 1000) / 1000;
const today = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const validMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const has = (ctx, p) => permsOf(ctx.user).includes(p);
const pj = (v, d = {}) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const nnum = (x, label, min = 0) => {
  const v = x === '' || x == null ? 0 : parseFloat(x);
  if (!isFinite(v) || v < min) fail(400, `${label}: قيمة غير صالحة`);
  return v;
};
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
const monthDays = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();

function needWrite(ctx, perm) {
  need(ctx, perm);
  if (ctx.env.HR_WRITE !== '1') fail(403, 'التعديل على بيانات الموارد البشرية مقفل في هذه النسخة التجريبية حتى لا يتأثر الموقع الحالي (HR_WRITE)');
}
async function hist(ctx, e, k, a, b) {
  await ctx.env.DB.prepare('INSERT INTO stf_hist (co,id,e,at,k,a,b,"by") VALUES (?,?,?,?,?,?,?,?)')
    .bind(ctx.co, rand(5), e, now(), k, a == null ? '' : String(a), b == null ? '' : String(b), ctx.user.name).run();
}

// ---------- settings & lookups ----------
const DEF_HRCFG = { workDays: 26, dayHours: 8, otNormal: 1.25, otRest: 1.5, otHoliday: 2, annualDays: 30, lateGraceMin: 10, expiryAlertDays: 60 };
const hrCfgKey = (co) => `v2:co:${co}:hrcfg`;
async function hrCfg(ctx) { return { ...DEF_HRCFG, ...((await kvGet(ctx.env, hrCfgKey(ctx.co))) || {}) }; }
async function branches(ctx) {
  const b = (await kvGet(ctx.env, `co:${ctx.co}:branches`)) || [];
  return b.map((x) => ({ id: x.id, name: x.name, on: x.on !== false }));
}
export const LEAVE_TYPES = { annual: 'سنوية', sick: 'مرضية', emergency: 'طارئة', unpaid: 'بدون راتب', maternity: 'وضع', hajj: 'حج', other: 'أخرى' };
const ATT_ST = { ok: 'حاضر', late: 'متأخر', absent: 'غائب', excused: 'معذور', off: 'راحة', leave: 'إجازة' };

on('GET', '/api/hr/meta', async (ctx) => {
  need(ctx, 'hr.view');
  const jobs = await ctx.env.DB.prepare("SELECT DISTINCT job FROM stf_emp WHERE co=? AND job<>'' ORDER BY job").bind(ctx.co).all();
  return json({
    branches: await branches(ctx), jobs: jobs.results.map((x) => x.job), leaveTypes: LEAVE_TYPES, attSt: ATT_ST,
    cfg: await hrCfg(ctx), writable: ctx.env.HR_WRITE === '1',
  });
});
on('PUT', '/api/hr/cfg', async (ctx) => {
  needWrite(ctx, 'hr.pay');
  const b = await body(ctx.req);
  const c = {};
  for (const k of Object.keys(DEF_HRCFG)) c[k] = nnum(b[k], k);
  if (!c.workDays || !c.dayHours) fail(400, 'أيام العمل وساعات اليوم يجب أن تكون أكبر من صفر');
  await kvPut(ctx.env, hrCfgKey(ctx.co), c);
  await audit(ctx, 'hr.cfg', null, c);
  return json({ ok: true });
});

// ---------- employees ----------
const PROF_F = ['nat', 'gender', 'civil', 'civilExp', 'passport', 'passportExp', 'dob', 'join', 'email', 'addr', 'emergency', 'notes'];
const PAY_F = ['basic', 'housing', 'transport', 'other'];
function expiring(prof, days) {
  const lim = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const out = [];
  for (const [f, l] of [['civilExp', 'البطاقة المدنية'], ['passportExp', 'الجواز']]) {
    if (prof[f] && prof[f] <= lim) out.push({ k: f, label: l, d: prof[f], expired: prof[f] < today() });
  }
  return out;
}

on('GET', '/api/hr/emps', async (ctx) => {
  need(ctx, 'hr.view');
  const p = ctx.url.searchParams;
  let sql = `SELECT e.*, pr.v prof FROM stf_emp e LEFT JOIN stf_prof pr ON pr.co=e.co AND pr.e=e.id WHERE e.co=?`;
  const a = [ctx.co];
  if (p.get('br')) { sql += ' AND e.br=?'; a.push(s(p.get('br'), 20)); }
  if (p.get('act') !== 'all') { sql += ' AND e.act=?'; a.push(p.get('act') === '0' ? 0 : 1); }
  const q = s(p.get('q'), 40);
  if (q) { sql += ' AND (e.name LIKE ? OR e.code LIKE ? OR e.phone LIKE ?)'; const l = `%${q.replace(/[%_]/g, '')}%`; a.push(l, l, l); }
  const nat = s(p.get('nat'), 40), gender = s(p.get('gender'), 10);
  if (nat) { sql += " AND upper(json_extract(pr.v,'$.nat'))=upper(?)"; a.push(nat); }
  if (gender) { sql += " AND lower(json_extract(pr.v,'$.gender'))=lower(?)"; a.push(gender); }
  sql += ' ORDER BY e.br, e.ord, e.name LIMIT 1000';
  const [r, cfg, nl] = await Promise.all([ctx.env.DB.prepare(sql).bind(...a).all(), hrCfg(ctx),
    ctx.env.DB.prepare(`SELECT DISTINCT upper(json_extract(pr.v,'$.nat')) n FROM stf_prof pr JOIN stf_emp e ON e.co=pr.co AND e.id=pr.e WHERE pr.co=? AND e.act=1 AND json_valid(pr.v) AND coalesce(json_extract(pr.v,'$.nat'),'')<>'' ORDER BY n`).bind(ctx.co).all()]);
  return json({
    nats: nl.results.map((x) => x.n),
    items: r.results.map(({ prof, ...e }) => { const pr = pj(prof); return { ...e, nat: pr.nat || '', gender: pr.gender || '', alerts: expiring(pr, cfg.expiryAlertDays) }; }),
  });
});

on('GET', '/api/hr/emps/:id', async (ctx, { id }) => {
  need(ctx, 'hr.view');
  const DB = ctx.env.DB;
  const e = await DB.prepare('SELECT * FROM stf_emp WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!e) fail(404, 'الموظف غير موجود');
  const y = today().slice(0, 4);
  const [prof, pay, docs, hs, bal, used, leaves, cfg] = await Promise.all([
    DB.prepare('SELECT v FROM stf_prof WHERE co=? AND e=?').bind(ctx.co, id).first(),
    has(ctx, 'hr.pay') ? DB.prepare('SELECT v FROM stf_pay WHERE co=? AND e=?').bind(ctx.co, id).first() : null,
    DB.prepare('SELECT id,name,exp,mime,size,"by",at FROM stf_doc WHERE co=? AND e=? ORDER BY at DESC').bind(ctx.co, id).all(),
    DB.prepare('SELECT * FROM stf_hist WHERE co=? AND e=? ORDER BY at DESC LIMIT 50').bind(ctx.co, id).all(),
    DB.prepare('SELECT v FROM hr_bal WHERE co=? AND e=?').bind(ctx.co, id).first(),
    DB.prepare("SELECT COALESCE(SUM(days),0) n FROM hr_leave WHERE co=? AND e=? AND k='annual' AND st='ok' AND substr(d1,1,4)=?").bind(ctx.co, id, y).first(),
    DB.prepare('SELECT * FROM hr_leave WHERE co=? AND e=? ORDER BY d1 DESC LIMIT 20').bind(ctx.co, id).all(),
    hrCfg(ctx),
  ]);
  const b = pj(bal?.v);
  const entitled = (b.annual ?? cfg.annualDays) + (b.carry || 0);
  const p = pj(prof?.v);
  return json({
    emp: e, prof: p, pay: pay ? pj(pay.v) : null, docs: docs.results, hist: hs.results, leaves: leaves.results,
    balance: { annual: b.annual ?? cfg.annualDays, carry: b.carry || 0, used: used.n, left: r3(entitled - used.n) },
    alerts: expiring(p, cfg.expiryAlertDays),
  });
});

function cleanEmp(b) {
  const e = { code: s(b.code, 20), name: s(b.name, 80), br: s(b.br, 20), job: s(b.job, 40), phone: s(b.phone, 30).replace(/[^\d+]/g, ''), ord: parseInt(b.ord, 10) || 0 };
  if (!e.name) fail(400, 'اسم الموظف مطلوب');
  return e;
}
function cleanProf(b) {
  const p = {};
  for (const f of PROF_F) p[f] = s(b?.[f], f === 'notes' || f === 'addr' ? 300 : 80);
  for (const f of ['civilExp', 'passportExp', 'dob', 'join']) if (p[f] && !validDate(p[f])) fail(400, 'تاريخ غير صالح');
  p.gender = /^f/i.test(p.gender) ? 'Female' : /^m/i.test(p.gender) ? 'Male' : '';
  p.nat = p.nat.toUpperCase();
  return p;
}
function cleanPay(b) {
  const p = {};
  for (const f of PAY_F) p[f] = r3(nnum(b?.[f], f));
  p.method = b?.method === 'cash' ? 'cash' : 'bank';
  p.bank = s(b?.bank, 60);
  p.iban = s(b?.iban, 40).replace(/\s/g, '').toUpperCase();
  return p;
}

on('POST', '/api/hr/emps', async (ctx) => {
  needWrite(ctx, 'hr.edit');
  const b = await body(ctx.req);
  const e = cleanEmp(b);
  if (e.code) {
    const dup = await ctx.env.DB.prepare('SELECT name FROM stf_emp WHERE co=? AND code=?').bind(ctx.co, e.code).first();
    if (dup) fail(409, `الرقم الوظيفي مستخدم للموظف ${dup.name}`);
  }
  const id = rand(5);
  const stmts = [
    ctx.env.DB.prepare('INSERT INTO stf_emp (co,id,code,name,br,job,phone,act,ord,at) VALUES (?,?,?,?,?,?,?,1,?,?)')
      .bind(ctx.co, id, e.code, e.name, e.br, e.job, e.phone, e.ord, now()),
    ctx.env.DB.prepare('INSERT INTO stf_prof (co,e,v,"by",at) VALUES (?,?,?,?,?)').bind(ctx.co, id, JSON.stringify(cleanProf(b.prof)), ctx.user.name, now()),
  ];
  if (b.pay && has(ctx, 'hr.pay')) stmts.push(ctx.env.DB.prepare('INSERT INTO stf_pay (co,e,v,"by",at) VALUES (?,?,?,?,?)').bind(ctx.co, id, JSON.stringify(cleanPay(b.pay)), ctx.user.name, now()));
  await ctx.env.DB.batch(stmts);
  await hist(ctx, id, 'join', '', e.br);
  await audit(ctx, 'hr.emp.create', id, { name: e.name });
  return json({ ok: true, id });
});

on('PUT', '/api/hr/emps/:id', async (ctx, { id }) => {
  needWrite(ctx, 'hr.edit');
  const b = await body(ctx.req);
  const DB = ctx.env.DB;
  const old = await DB.prepare('SELECT * FROM stf_emp WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!old) fail(404, 'الموظف غير موجود');
  const e = cleanEmp(b);
  if (e.code && e.code !== old.code) {
    const dup = await DB.prepare('SELECT name FROM stf_emp WHERE co=? AND code=? AND id<>?').bind(ctx.co, e.code, id).first();
    if (dup) fail(409, `الرقم الوظيفي مستخدم للموظف ${dup.name}`);
  }
  const act = b.act === undefined ? old.act : (b.act ? 1 : 0);
  const stmts = [DB.prepare('UPDATE stf_emp SET code=?,name=?,br=?,job=?,phone=?,act=?,ord=? WHERE co=? AND id=?')
    .bind(e.code, e.name, e.br, e.job, e.phone, act, e.ord, ctx.co, id)];
  if (b.prof) stmts.push(DB.prepare('INSERT INTO stf_prof (co,e,v,"by",at) VALUES (?,?,?,?,?) ON CONFLICT(co,e) DO UPDATE SET v=excluded.v,"by"=excluded."by",at=excluded.at')
    .bind(ctx.co, id, JSON.stringify(cleanProf(b.prof)), ctx.user.name, now()));
  let payChanged = false;
  if (b.pay && has(ctx, 'hr.pay')) {
    const oldPay = pj((await DB.prepare('SELECT v FROM stf_pay WHERE co=? AND e=?').bind(ctx.co, id).first())?.v);
    const np = cleanPay(b.pay);
    payChanged = oldPay.basic !== np.basic;
    if (payChanged) await hist(ctx, id, 'basic', oldPay.basic ?? '', np.basic);
    stmts.push(DB.prepare('INSERT INTO stf_pay (co,e,v,"by",at) VALUES (?,?,?,?,?) ON CONFLICT(co,e) DO UPDATE SET v=excluded.v,"by"=excluded."by",at=excluded.at')
      .bind(ctx.co, id, JSON.stringify(np), ctx.user.name, now()));
  }
  await DB.batch(stmts);
  if (old.br !== e.br) await hist(ctx, id, 'br', old.br, e.br);
  if ((old.job || '') !== e.job) await hist(ctx, id, 'job', old.job, e.job);
  if (old.act !== act) await hist(ctx, id, act ? 'rejoin' : 'leave', '', '');
  await audit(ctx, 'hr.emp.update', id, { name: e.name, pay: payChanged || undefined });
  return json({ ok: true });
});

// documents (stored base64 in stf_doc.data like the current site)
on('POST', '/api/hr/emps/:id/docs', async (ctx, { id }) => {
  needWrite(ctx, 'hr.edit');
  const b = await body(ctx.req);
  const data = String(b.data || '');
  if (!/^[A-Za-z0-9+/=]+$/.test(data)) fail(400, 'ملف غير صالح');
  if (data.length > 1400000) fail(400, 'حجم الملف أكبر من 1 ميغابايت');
  const mime = s(b.mime, 60);
  if (!/^(image\/(png|jpeg|webp)|application\/pdf)$/.test(mime)) fail(400, 'الأنواع المسموحة: PDF أو صورة');
  if (b.exp && !validDate(b.exp)) fail(400, 'تاريخ غير صالح');
  const did = rand(5);
  await ctx.env.DB.prepare('INSERT INTO stf_doc (co,id,e,name,exp,mime,size,data,"by",at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(ctx.co, did, id, s(b.name, 80) || 'مستند', s(b.exp, 10), mime, Math.floor(data.length * 0.75), data, ctx.user.name, now()).run();
  await audit(ctx, 'hr.doc.add', id, { name: s(b.name, 80) });
  return json({ ok: true, id: did });
});
on('GET', '/api/hr/docs/:id', async (ctx, { id }) => {
  need(ctx, 'hr.view');
  const d = await ctx.env.DB.prepare('SELECT name,mime,data FROM stf_doc WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!d) fail(404, 'المستند غير موجود');
  const raw = d.data.includes(',') && d.data.startsWith('data:') ? d.data.split(',')[1] : d.data;
  const bin = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  const safeMime = /^(image\/(png|jpeg|webp)|application\/pdf)$/.test(d.mime) ? d.mime : 'application/octet-stream';
  return new Response(bin, { headers: { 'content-type': safeMime, 'content-disposition': `inline; filename="doc"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
});
on('DELETE', '/api/hr/docs/:id', async (ctx, { id }) => {
  needWrite(ctx, 'hr.edit');
  const r = await ctx.env.DB.prepare('DELETE FROM stf_doc WHERE co=? AND id=?').bind(ctx.co, id).run();
  if (!r.meta.changes) fail(404, 'المستند غير موجود');
  await audit(ctx, 'hr.doc.del', id);
  return json({ ok: true });
});

on('GET', '/api/hr/alerts', async (ctx) => {
  need(ctx, 'hr.view');
  const cfg = await hrCfg(ctx);
  const lim = new Date(Date.now() + cfg.expiryAlertDays * 86400000).toISOString().slice(0, 10);
  const [emps, docs, pend, ereq] = await Promise.all([
    ctx.env.DB.prepare('SELECT e.id,e.name,e.br,p.v FROM stf_emp e JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1').bind(ctx.co).all(),
    ctx.env.DB.prepare("SELECT d.id,d.e,d.name,d.exp,e.name ename FROM stf_doc d JOIN stf_emp e ON e.co=d.co AND e.id=d.e WHERE d.co=? AND e.act=1 AND d.exp<>'' AND d.exp<=?").bind(ctx.co, lim).all(),
    ctx.env.DB.prepare("SELECT COUNT(*) n FROM hr_leave WHERE co=? AND st='pend'").bind(ctx.co).first(),
    ctx.env.DB.prepare("SELECT COUNT(*) n FROM hr_ereq WHERE co=? AND (st IS NULL OR st='' OR st='pend')").bind(ctx.co).first(),
  ]);
  const items = [];
  for (const e of emps.results) for (const a of expiring(pj(e.v), cfg.expiryAlertDays)) items.push({ e: e.id, name: e.name, what: a.label, d: a.d, expired: a.expired });
  for (const d of docs.results) items.push({ e: d.e, name: d.ename, what: d.name, d: d.exp, expired: d.exp < today() });
  items.sort((a, b) => a.d.localeCompare(b.d));
  return json({ expiring: items, pendingLeaves: pend.n, pendingReqs: ereq.n });
});

// ---------- attendance ----------
const toMin = (hhmm) => { const [h, m] = String(hhmm || '').split(':').map(Number); return isFinite(h) ? h * 60 + (m || 0) : null; };
const kwMin = (t) => { const d = new Date(t + 3 * 3600000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// one round of queries for a date range [d1, d2]; returns per-day accessors
async function rangeData(ctx, d1, d2, br) {
  const DB = ctx.env.DB;
  const empSql = 'SELECT id,code,name,br,job FROM stf_emp WHERE co=? AND act=1' + (br ? ' AND br=?' : '') + ' ORDER BY br, ord, name';
  const [emps, att, attm, sched, lv] = await Promise.all([
    DB.prepare(empSql).bind(...(br ? [ctx.co, br] : [ctx.co])).all(),
    DB.prepare('SELECT id,e,d,t,k,how,dist,pic,n FROM stf_att WHERE co=? AND d>=? AND d<=? ORDER BY t').bind(ctx.co, d1, d2).all(),
    DB.prepare('SELECT e,d,st,n,"by" FROM stf_attm WHERE co=? AND d>=? AND d<=?').bind(ctx.co, d1, d2).all(),
    DB.prepare('SELECT br,d,v FROM stf_day WHERE co=? AND d>=? AND d<=?' + (br ? ' AND br=?' : '')).bind(...(br ? [ctx.co, d1, d2, br] : [ctx.co, d1, d2])).all(),
    DB.prepare("SELECT e,k,d1,d2 FROM hr_leave WHERE co=? AND st='ok' AND d1<=? AND d2>=?").bind(ctx.co, d2, d1).all(),
  ]);
  return {
    emps: emps.results,
    day(d) {
      const shifts = {};
      for (const r of sched.results) if (r.d === d) for (const row of pj(r.v).rows || []) shifts[row.e] = (row.s || []).filter((x) => x[2] === 'w' || !x[2]);
      return {
        att: att.results.filter((x) => x.d === d),
        man: Object.fromEntries(attm.results.filter((x) => x.d === d).map((x) => [x.e, x])),
        onLeave: Object.fromEntries(lv.results.filter((x) => x.d1 <= d && x.d2 >= d).map((x) => [x.e, x.k])),
        shifts, hasSched: sched.results.some((r) => r.d === d),
      };
    },
  };
}
function judge(cfg, punches, shift, man, leaveK) {
  const ins = punches.filter((p) => p.k === 'in'), outs = punches.filter((p) => p.k === 'out');
  const first = ins[0] ? kwMin(ins[0].t) : null, last = outs.length ? kwMin(outs[outs.length - 1].t) : null;
  const start = shift?.length ? toMin(shift[0][0]) : null;
  let st;
  if (man?.st) st = man.st;
  else if (leaveK) st = 'leave';
  else if (first != null) st = start != null && first > start + cfg.lateGraceMin ? 'late' : 'ok';
  else if (shift && !shift.length) st = 'off';
  else if (shift?.length) st = 'absent';
  else st = '';
  const lateMin = first != null && start != null ? Math.max(0, first - start) : 0;
  return { st, first: first != null ? hhmm(first) : '', last: last != null ? hhmm(last) : '', lateMin, shift: shift?.map((x) => `${x[0]}-${x[1]}`).join('، ') || '' };
}

on('GET', '/api/hr/att', async (ctx) => {
  need(ctx, 'hr.view');
  const d = validDate(ctx.url.searchParams.get('d') || '') ? ctx.url.searchParams.get('d') : today();
  const br = s(ctx.url.searchParams.get('br'), 20);
  const [rd, cfg] = await Promise.all([rangeData(ctx, d, d, br), hrCfg(ctx)]);
  const x = { emps: rd.emps, ...rd.day(d) };
  const rows = x.emps.map((e) => {
    const punches = x.att.filter((p) => p.e === e.id);
    const j = judge(cfg, punches, x.shifts[e.id], x.man[e.id], x.onLeave[e.id]);
    return { ...e, ...j, punches: punches.map((p) => ({ k: p.k, t: p.t, how: p.how, dist: p.dist })), manual: x.man[e.id] || null, leave: x.onLeave[e.id] || null };
  });
  return json({ d, rows, hasSched: x.hasSched });
});

on('PUT', '/api/hr/attm', async (ctx) => {
  needWrite(ctx, 'hr.edit');
  const b = await body(ctx.req);
  const e = s(b.e, 20), d = s(b.d, 10);
  if (!validDate(d)) fail(400, 'تاريخ غير صالح');
  const emp = await ctx.env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=?').bind(ctx.co, e).first();
  if (!emp) fail(404, 'الموظف غير موجود');
  if (!b.st) {
    await ctx.env.DB.prepare('DELETE FROM stf_attm WHERE co=? AND e=? AND d=?').bind(ctx.co, e, d).run();
  } else {
    if (!(b.st in ATT_ST)) fail(400, 'حالة غير صالحة');
    await ctx.env.DB.prepare('INSERT INTO stf_attm (co,e,d,st,n,"by",at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(co,e,d) DO UPDATE SET st=excluded.st,n=excluded.n,"by"=excluded."by",at=excluded.at')
      .bind(ctx.co, e, d, b.st, s(b.n, 200), ctx.user.name, now()).run();
  }
  await audit(ctx, 'hr.att.set', e, { d, st: b.st || 'auto' });
  return json({ ok: true });
});

on('GET', '/api/hr/att/month', async (ctx) => {
  need(ctx, 'hr.view');
  const m = validMonth(ctx.url.searchParams.get('m') || '') ? ctx.url.searchParams.get('m') : today().slice(0, 7);
  const br = s(ctx.url.searchParams.get('br'), 20);
  const cfg = await hrCfg(ctx);
  const last = Math.min(monthDays(m), m === today().slice(0, 7) ? +today().slice(8, 10) : m > today().slice(0, 7) ? 0 : monthDays(m));
  const sum = {};
  const rd = await rangeData(ctx, `${m}-01`, `${m}-${String(monthDays(m)).padStart(2, '0')}`, br);
  for (let i = 1; i <= last; i++) {
    const d = `${m}-${String(i).padStart(2, '0')}`;
    const x = { emps: rd.emps, ...rd.day(d) };
    for (const e of x.emps) {
      const r = sum[e.id] || (sum[e.id] = { id: e.id, code: e.code, name: e.name, br: e.br, ok: 0, late: 0, lateMin: 0, absent: 0, leave: 0, excused: 0, off: 0, days: {} });
      const j = judge(cfg, x.att.filter((p) => p.e === e.id), x.shifts[e.id], x.man[e.id], x.onLeave[e.id]);
      r.days[i] = j.st;
      if (j.st in r) r[j.st]++;
      if (j.st === 'late') { r.ok++; r.lateMin += j.lateMin; }
    }
  }
  return json({ m, last, rows: Object.values(sum) });
});

// weekly schedule (read): rows from stf_day for the 7 days starting at d
on('GET', '/api/hr/sched', async (ctx) => {
  need(ctx, 'hr.view');
  const br = s(ctx.url.searchParams.get('br'), 20);
  if (!br) fail(400, 'اختر الفرع');
  const d0 = validDate(ctx.url.searchParams.get('d') || '') ? ctx.url.searchParams.get('d') : today();
  const days = [...Array(7)].map((_, i) => new Date(Date.parse(d0) + i * 86400000).toISOString().slice(0, 10));
  const [emps, rows] = await Promise.all([
    ctx.env.DB.prepare('SELECT id,name,job FROM stf_emp WHERE co=? AND act=1 AND br=? ORDER BY ord, name').bind(ctx.co, br).all(),
    ctx.env.DB.prepare('SELECT d,v FROM stf_day WHERE co=? AND br=? AND d>=? AND d<=?').bind(ctx.co, br, days[0], days[6]).all(),
  ]);
  const byDay = Object.fromEntries(rows.results.map((r) => [r.d, pj(r.v)]));
  return json({
    days, emps: emps.results,
    grid: days.map((d) => {
      const v = byDay[d];
      return { d, from: v?.from || '', to: v?.to || '', note: v?.note || '', cells: Object.fromEntries((v?.rows || []).map((r) => [r.e, (r.s || []).map((x) => `${x[0]}-${x[1]}`).join(' ، ')])) };
    }),
  });
});

// ---------- leaves & requests ----------
on('GET', '/api/hr/leaves', async (ctx) => {
  need(ctx, 'hr.view');
  const p = ctx.url.searchParams;
  let sql = 'SELECT l.*, e.name ename, e.br FROM hr_leave l LEFT JOIN stf_emp e ON e.co=l.co AND e.id=l.e WHERE l.co=?';
  const a = [ctx.co];
  if (['pend', 'ok', 'no'].includes(p.get('st'))) { sql += ' AND l.st=?'; a.push(p.get('st')); }
  if (/^\d{4}$/.test(p.get('y') || '')) { sql += ' AND substr(l.d1,1,4)=?'; a.push(p.get('y')); }
  if (p.get('e')) { sql += ' AND l.e=?'; a.push(s(p.get('e'), 20)); }
  sql += ' ORDER BY l.d1 DESC LIMIT 500';
  const r = await ctx.env.DB.prepare(sql).bind(...a).all();
  return json({ items: r.results });
});

on('POST', '/api/hr/leaves', async (ctx) => {
  needWrite(ctx, 'hr.edit');
  const b = await body(ctx.req);
  const e = await ctx.env.DB.prepare('SELECT id,name FROM stf_emp WHERE co=? AND id=?').bind(ctx.co, s(b.e, 20)).first();
  if (!e) fail(400, 'اختر الموظف');
  if (!(b.k in LEAVE_TYPES)) fail(400, 'نوع الإجازة غير صالح');
  if (!validDate(b.d1) || !validDate(b.d2) || b.d2 < b.d1) fail(400, 'تواريخ الإجازة غير صالحة');
  const days = b.days === '' || b.days == null ? daysBetween(b.d1, b.d2) : nnum(b.days, 'عدد الأيام');
  const overlap = await ctx.env.DB.prepare("SELECT id FROM hr_leave WHERE co=? AND e=? AND st IN ('ok','pend') AND d1<=? AND d2>=?").bind(ctx.co, e.id, b.d2, b.d1).first();
  if (overlap) fail(409, 'يوجد إجازة أخرى في نفس الفترة');
  const approve = !!b.approve && has(ctx, 'hr.approve');
  const id = rand(5);
  await ctx.env.DB.prepare('INSERT INTO hr_leave (co,id,e,k,d1,d2,days,st,n,src,"by",at,dby,dat) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(ctx.co, id, e.id, b.k, b.d1, b.d2, days, approve ? 'ok' : 'pend', s(b.n, 300), 'hr', ctx.user.name, now(), approve ? ctx.user.name : null, approve ? now() : null).run();
  await audit(ctx, 'hr.leave.create', e.id, { k: b.k, d1: b.d1, d2: b.d2, days, approved: approve });
  return json({ ok: true, id });
});

on('POST', '/api/hr/leaves/:id/decide', async (ctx, { id }) => {
  needWrite(ctx, 'hr.approve');
  const b = await body(ctx.req);
  if (!['ok', 'no', 'pend'].includes(b.st)) fail(400, 'قرار غير صالح');
  const r = await ctx.env.DB.prepare('UPDATE hr_leave SET st=?, dby=?, dat=?, dn=? WHERE co=? AND id=?').bind(b.st, ctx.user.name, now(), s(b.dn, 200), ctx.co, id).run();
  if (!r.meta.changes) fail(404, 'الإجازة غير موجودة');
  await audit(ctx, 'hr.leave.decide', id, { st: b.st });
  return json({ ok: true });
});

on('GET', '/api/hr/ereqs', async (ctx) => {
  need(ctx, 'hr.view');
  const r = await ctx.env.DB.prepare('SELECT q.*, e.name ename, e.br FROM hr_ereq q LEFT JOIN stf_emp e ON e.co=q.co AND e.id=q.e WHERE q.co=? ORDER BY q.at DESC LIMIT 300').bind(ctx.co).all();
  return json({ items: r.results.map((x) => ({ ...x, v: pj(x.v, x.v) })) });
});
on('POST', '/api/hr/ereqs/:id/decide', async (ctx, { id }) => {
  needWrite(ctx, 'hr.approve');
  const b = await body(ctx.req);
  if (!['ok', 'no'].includes(b.st)) fail(400, 'قرار غير صالح');
  const r = await ctx.env.DB.prepare('UPDATE hr_ereq SET st=?, dby=?, dat=?, dn=? WHERE co=? AND id=?').bind(b.st, ctx.user.name, now(), s(b.dn, 200), ctx.co, id).run();
  if (!r.meta.changes) fail(404, 'الطلب غير موجود');
  await audit(ctx, 'hr.req.decide', id, { st: b.st });
  return json({ ok: true });
});

on('PUT', '/api/hr/bal/:e', async (ctx, { e }) => {
  needWrite(ctx, 'hr.edit');
  const b = await body(ctx.req);
  const v = { annual: nnum(b.annual, 'الرصيد السنوي'), carry: nnum(b.carry, 'المرحّل', -365) };
  await ctx.env.DB.prepare('INSERT INTO hr_bal (co,e,v,"by",at) VALUES (?,?,?,?,?) ON CONFLICT(co,e) DO UPDATE SET v=excluded.v,"by"=excluded."by",at=excluded.at')
    .bind(ctx.co, e, JSON.stringify(v), ctx.user.name, now()).run();
  await audit(ctx, 'hr.bal', e, v);
  return json({ ok: true });
});

// ---------- payroll: adjustments, loans, overtime ----------
on('GET', '/api/hr/adj', async (ctx) => {
  need(ctx, 'hr.pay');
  const m = s(ctx.url.searchParams.get('m'), 7);
  const [adj, ot, loans] = await Promise.all([
    ctx.env.DB.prepare('SELECT a.*, e.name ename FROM hr_adj a LEFT JOIN stf_emp e ON e.co=a.co AND e.id=a.e WHERE a.co=? AND a.m=? ORDER BY a.at').bind(ctx.co, m).all(),
    ctx.env.DB.prepare('SELECT o.*, e.name ename FROM hr_ot o LEFT JOIN stf_emp e ON e.co=o.co AND e.id=o.e WHERE o.co=? AND substr(o.d,1,7)=? ORDER BY o.d').bind(ctx.co, m).all(),
    ctx.env.DB.prepare('SELECT l.*, e.name ename FROM hr_loan l LEFT JOIN stf_emp e ON e.co=l.co AND e.id=l.e WHERE l.co=? ORDER BY l.at DESC').bind(ctx.co).all(),
  ]);
  const paid = await loanPaid(ctx, '9999-99');
  return json({ adj: adj.results, ot: ot.results, loans: loans.results.map((l) => ({ ...l, paid: paid[l.id] || 0, left: r3(l.amt - (paid[l.id] || 0)) })) });
});
async function monthOpen(ctx, m) {
  const r = await ctx.env.DB.prepare('SELECT v FROM hr_payrun WHERE co=? AND m=?').bind(ctx.co, m).first();
  if (pj(r?.v).st === 'final') fail(400, `رواتب ${m} معتمدة. أعد فتحها أولاً للتعديل`);
}
on('POST', '/api/hr/adj', async (ctx) => {
  needWrite(ctx, 'hr.pay');
  const b = await body(ctx.req);
  if (!validMonth(b.m)) fail(400, 'الشهر غير صالح');
  await monthOpen(ctx, b.m);
  if (!['bonus', 'ded'].includes(b.k)) fail(400, 'النوع غير صالح');
  const e = await ctx.env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=?').bind(ctx.co, s(b.e, 20)).first();
  if (!e) fail(400, 'اختر الموظف');
  const amt = r3(nnum(b.amt, 'المبلغ'));
  if (!amt) fail(400, 'المبلغ مطلوب');
  const id = rand(5);
  await ctx.env.DB.prepare('INSERT INTO hr_adj (co,id,e,m,k,amt,n,"by",at) VALUES (?,?,?,?,?,?,?,?,?)').bind(ctx.co, id, e.id, b.m, b.k, amt, s(b.n, 200), ctx.user.name, now()).run();
  await audit(ctx, 'hr.adj.add', e.id, { m: b.m, k: b.k, amt });
  return json({ ok: true });
});
on('DELETE', '/api/hr/adj/:id', async (ctx, { id }) => {
  needWrite(ctx, 'hr.pay');
  const a = await ctx.env.DB.prepare('SELECT m FROM hr_adj WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!a) fail(404, 'غير موجود');
  await monthOpen(ctx, a.m);
  await ctx.env.DB.prepare('DELETE FROM hr_adj WHERE co=? AND id=?').bind(ctx.co, id).run();
  await audit(ctx, 'hr.adj.del', id);
  return json({ ok: true });
});
on('POST', '/api/hr/ot', async (ctx) => {
  needWrite(ctx, 'hr.pay');
  const b = await body(ctx.req);
  if (!validDate(b.d)) fail(400, 'التاريخ غير صالح');
  await monthOpen(ctx, b.d.slice(0, 7));
  if (!['normal', 'rest', 'holiday'].includes(b.k)) fail(400, 'النوع غير صالح');
  const e = await ctx.env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=?').bind(ctx.co, s(b.e, 20)).first();
  if (!e) fail(400, 'اختر الموظف');
  const hrs = nnum(b.h, 'الساعات');
  if (!hrs || hrs > 24) fail(400, 'عدد الساعات غير صالح');
  await ctx.env.DB.prepare('INSERT INTO hr_ot (co,id,e,d,h,k,n,"by",at) VALUES (?,?,?,?,?,?,?,?,?)').bind(ctx.co, rand(5), e.id, b.d, hrs, b.k, s(b.n, 200), ctx.user.name, now()).run();
  await audit(ctx, 'hr.ot.add', e.id, { d: b.d, h: hrs, k: b.k });
  return json({ ok: true });
});
on('DELETE', '/api/hr/ot/:id', async (ctx, { id }) => {
  needWrite(ctx, 'hr.pay');
  const o = await ctx.env.DB.prepare('SELECT d FROM hr_ot WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!o) fail(404, 'غير موجود');
  await monthOpen(ctx, o.d.slice(0, 7));
  await ctx.env.DB.prepare('DELETE FROM hr_ot WHERE co=? AND id=?').bind(ctx.co, id).run();
  await audit(ctx, 'hr.ot.del', id);
  return json({ ok: true });
});
on('POST', '/api/hr/loans', async (ctx) => {
  needWrite(ctx, 'hr.pay');
  const b = await body(ctx.req);
  const e = await ctx.env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=?').bind(ctx.co, s(b.e, 20)).first();
  if (!e) fail(400, 'اختر الموظف');
  const amt = r3(nnum(b.amt, 'مبلغ السلفة')), inst = r3(nnum(b.inst, 'القسط'));
  if (!amt || !inst || inst > amt) fail(400, 'المبلغ والقسط غير صالحين');
  if (!validMonth(b.m1)) fail(400, 'شهر بداية الخصم غير صالح');
  await ctx.env.DB.prepare('INSERT INTO hr_loan (co,id,e,amt,inst,m1,stop,n,"by",at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(ctx.co, rand(5), e.id, amt, inst, b.m1, '', s(b.n, 200), ctx.user.name, now()).run();
  await audit(ctx, 'hr.loan.add', e.id, { amt, inst, m1: b.m1 });
  return json({ ok: true });
});
on('PUT', '/api/hr/loans/:id', async (ctx, { id }) => {
  needWrite(ctx, 'hr.pay');
  const b = await body(ctx.req);
  const stop = b.stop ? today().slice(0, 7) : '';
  const r = await ctx.env.DB.prepare('UPDATE hr_loan SET stop=? WHERE co=? AND id=?').bind(stop, ctx.co, id).run();
  if (!r.meta.changes) fail(404, 'السلفة غير موجودة');
  await audit(ctx, 'hr.loan.stop', id, { stop });
  return json({ ok: true });
});

// installments already deducted in FINAL payruns before month m
async function loanPaid(ctx, m) {
  const r = await ctx.env.DB.prepare('SELECT v FROM hr_payrun WHERE co=? AND m<?').bind(ctx.co, m).all();
  const paid = {};
  for (const x of r.results) {
    const v = pj(x.v);
    if (v.st !== 'final') continue;
    for (const row of v.rows || []) for (const l of row.loans || []) paid[l.id] = (paid[l.id] || 0) + l.amt;
  }
  return paid;
}

async function computePayroll(ctx, m) {
  const DB = ctx.env.DB;
  const cfg = await hrCfg(ctx);
  const m0 = `${m}-01`, m1 = `${m}-${String(monthDays(m)).padStart(2, '0')}`;
  const [emps, pays, adj, ot, loans, perf, unpaid, brs] = await Promise.all([
    DB.prepare('SELECT id,code,name,br,job FROM stf_emp WHERE co=? AND act=1 ORDER BY br, ord, name').bind(ctx.co).all(),
    DB.prepare('SELECT e,v FROM stf_pay WHERE co=?').bind(ctx.co).all(),
    DB.prepare('SELECT * FROM hr_adj WHERE co=? AND m=?').bind(ctx.co, m).all(),
    DB.prepare('SELECT * FROM hr_ot WHERE co=? AND d>=? AND d<=?').bind(ctx.co, m0, m1).all(),
    DB.prepare("SELECT * FROM hr_loan WHERE co=? AND m1<=? AND (stop IS NULL OR stop='' OR stop>?)").bind(ctx.co, m, m).all(),
    DB.prepare('SELECT e,inc FROM stf_perf WHERE co=? AND m=?').bind(ctx.co, m).all(),
    DB.prepare("SELECT e,d1,d2 FROM hr_leave WHERE co=? AND k='unpaid' AND st='ok' AND d1<=? AND d2>=?").bind(ctx.co, m1, m0).all(),
    branches(ctx),
  ]);
  const paid = await loanPaid(ctx, m);
  const payOf = Object.fromEntries(pays.results.map((p) => [p.e, pj(p.v)]));
  const brName = Object.fromEntries(brs.map((b) => [b.id, b.name]));
  const mult = { normal: cfg.otNormal, rest: cfg.otRest, holiday: cfg.otHoliday };
  const rows = emps.results.map((e) => {
    const p = payOf[e.id] || {};
    const basic = +p.basic || 0, allow = r3((+p.housing || 0) + (+p.transport || 0) + (+p.other || 0));
    const day = basic / cfg.workDays, hour = day / cfg.dayHours;
    const otRows = ot.results.filter((o) => o.e === e.id);
    const otHours = otRows.reduce((a, o) => a + o.h, 0);
    const otAmt = r3(otRows.reduce((a, o) => a + o.h * hour * (mult[o.k] || cfg.otNormal), 0));
    const inc = r3(perf.results.filter((x) => x.e === e.id).reduce((a, x) => a + (x.inc || 0), 0));
    const bonus = r3(adj.results.filter((a) => a.e === e.id && a.k === 'bonus').reduce((a, x) => a + x.amt, 0));
    const ded = r3(adj.results.filter((a) => a.e === e.id && a.k === 'ded').reduce((a, x) => a + x.amt, 0));
    let unpaidDays = 0;
    for (const l of unpaid.results.filter((x) => x.e === e.id)) unpaidDays += daysBetween(l.d1 < m0 ? m0 : l.d1, l.d2 > m1 ? m1 : l.d2);
    const unpaidAmt = r3(Math.min(basic, unpaidDays * day));
    const lns = loans.results.filter((l) => l.e === e.id).map((l) => ({ id: l.id, amt: r3(Math.min(l.inst, l.amt - (paid[l.id] || 0))) })).filter((l) => l.amt > 0);
    const loanAmt = r3(lns.reduce((a, l) => a + l.amt, 0));
    const gross = r3(basic + allow + otAmt + inc + bonus);
    const net = r3(gross - ded - loanAmt - unpaidAmt);
    return { e: e.id, code: e.code, name: e.name, br: brName[e.br] || e.br, job: e.job, basic, allow, otHours, otAmt, inc, bonus, ded, unpaidDays, unpaidAmt, loans: lns, loanAmt, gross, net,
      method: p.method || '', bank: p.bank || '', iban: p.iban || '', noPay: !p.basic };
  });
  const tot = (k) => r3(rows.reduce((a, r) => a + r[k], 0));
  return { m, st: 'draft', rows, totals: { n: rows.length, basic: tot('basic'), allow: tot('allow'), otAmt: tot('otAmt'), inc: tot('inc'), bonus: tot('bonus'), ded: tot('ded'), loanAmt: tot('loanAmt'), unpaidAmt: tot('unpaidAmt'), gross: tot('gross'), net: tot('net') } };
}

on('GET', '/api/hr/pay', async (ctx) => {
  need(ctx, 'hr.pay');
  const m = validMonth(ctx.url.searchParams.get('m') || '') ? ctx.url.searchParams.get('m') : today().slice(0, 7);
  const saved = await ctx.env.DB.prepare('SELECT v,"by",at FROM hr_payrun WHERE co=? AND m=?').bind(ctx.co, m).first();
  if (saved && pj(saved.v).st === 'final') return json({ ...pj(saved.v), savedBy: saved.by, savedAt: saved.at });
  return json({ ...(await computePayroll(ctx, m)), live: true, savedBy: saved?.by || null, savedAt: saved?.at || null });
});
on('POST', '/api/hr/pay/final', async (ctx) => {
  needWrite(ctx, 'hr.pay');
  const { m } = await body(ctx.req);
  if (!validMonth(m)) fail(400, 'الشهر غير صالح');
  await monthOpen(ctx, m);
  const run = await computePayroll(ctx, m);
  run.st = 'final';
  await ctx.env.DB.prepare('INSERT INTO hr_payrun (co,m,v,"by",at) VALUES (?,?,?,?,?) ON CONFLICT(co,m) DO UPDATE SET v=excluded.v,"by"=excluded."by",at=excluded.at')
    .bind(ctx.co, m, JSON.stringify(run), ctx.user.name, now()).run();
  await audit(ctx, 'hr.pay.final', m, { net: run.totals.net, n: run.totals.n });
  return json({ ok: true });
});
on('POST', '/api/hr/pay/reopen', async (ctx) => {
  needWrite(ctx, 'hr.pay');
  if (!['owner', 'admin'].includes(ctx.user.role)) fail(403, 'إعادة فتح الرواتب للمالك أو مدير النظام فقط');
  const { m } = await body(ctx.req);
  if (!validMonth(m)) fail(400, 'الشهر غير صالح');
  const later = await ctx.env.DB.prepare('SELECT m FROM hr_payrun WHERE co=? AND m>? AND v LIKE \'%"st":"final"%\' LIMIT 1').bind(ctx.co, m).first();
  if (later) fail(400, `لا يمكن إعادة الفتح: رواتب ${later.m} معتمدة بعده`);
  await ctx.env.DB.prepare('DELETE FROM hr_payrun WHERE co=? AND m=?').bind(ctx.co, m).run();
  await audit(ctx, 'hr.pay.reopen', m);
  return json({ ok: true });
});
