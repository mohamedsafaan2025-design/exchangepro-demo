// Phase 2 routes: customers, beneficiaries, transfers, currency exchange, limits & settings, till summary
import { fail, json, now, audit, body, need, kvGet, kvPut, liveKey, v2Key, permsOf, on } from './core.js';

const TZ = '+03:00'; // Kuwait
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const s = (x, n = 120) => String(x ?? '').trim().slice(0, n);
const today = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const dayStart = (d) => Date.parse(`${d}T00:00:00${TZ}`);
const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const num = (x, label) => {
  const v = typeof x === 'number' ? x : parseFloat(String(x ?? '').replace(/,/g, ''));
  if (!isFinite(v) || v <= 0) fail(400, `${label}: قيمة غير صالحة`);
  return v;
};
const has = (ctx, p) => permsOf(ctx.user).includes(p);
const needAny = (ctx, ...ps) => { need(ctx); if (!ps.some((p) => has(ctx, p))) fail(403, 'ليس لديك صلاحية'); };

async function nextNo(ctx, k) {
  const r = await ctx.env.DB.prepare(
    'INSERT INTO v2_counters (co, k, n) VALUES (?, ?, 1) ON CONFLICT(co, k) DO UPDATE SET n = n + 1 RETURNING n'
  ).bind(ctx.co, k).first();
  return r.n;
}

// ---------- settings ----------
export const DEFAULT_CFG = {
  company: { name: 'MS Nextora', nameEn: 'MS Nextora', addr: '', phone: '', license: '', footer: 'شكراً لتعاملكم معنا' },
  limits: { perTxn: 3000, daily: 5000, monthly: 20000, declAbove: 1000, fxIdAbove: 1000, defaultFee: 1, blockExpiredId: true },
  purposes: ['إعالة الأسرة', 'تعليم', 'علاج', 'شراء عقار', 'سداد ديون', 'استثمار', 'أخرى'],
  sources: ['راتب', 'مدخرات', 'تجارة', 'أخرى'],
  payMethods: ['نقداً', 'كي نت', 'تحويل بنكي'],
  declText: 'أقر أنا الموقع أدناه بأن بيانات الهوية المقدمة صحيحة وسارية المفعول، وأن الأموال المحوّلة من مصدر مشروع وتخصني، وأن الغرض من التحويل كما هو مذكور أعلاه، وأتحمل المسؤولية القانونية الكاملة عن صحة هذه البيانات.',
};
const cfgKey = (co) => `v2:co:${co}:xcfg`;
async function getCfg(ctx) {
  const c = (await kvGet(ctx.env, cfgKey(ctx.co))) || {};
  return {
    ...DEFAULT_CFG, ...c,
    company: { ...DEFAULT_CFG.company, ...(c.company || {}) },
    limits: { ...DEFAULT_CFG.limits, ...(c.limits || {}) },
  };
}

on('GET', '/api/xcfg', async (ctx) => { need(ctx); return json(await getCfg(ctx)); });

on('PUT', '/api/xcfg', async (ctx) => {
  need(ctx, 'xcfg.edit');
  const b = await body(ctx.req);
  const strs = (a, n = 20) => (Array.isArray(a) ? a.map((x) => s(x, 60)).filter(Boolean).slice(0, n) : []);
  const L = b.limits || {};
  const lim = {};
  for (const k of ['perTxn', 'daily', 'monthly', 'declAbove', 'fxIdAbove', 'defaultFee']) {
    const v = parseFloat(L[k]);
    if (!isFinite(v) || v < 0) fail(400, `قيمة غير صالحة: ${k}`);
    lim[k] = v;
  }
  lim.blockExpiredId = !!L.blockExpiredId;
  const C = b.company || {};
  const cfg = {
    company: { name: s(C.name, 80), nameEn: s(C.nameEn, 80), addr: s(C.addr, 200), phone: s(C.phone, 40), license: s(C.license, 60), footer: s(C.footer, 200) },
    limits: lim,
    purposes: strs(b.purposes), sources: strs(b.sources), payMethods: strs(b.payMethods, 10),
    declText: s(b.declText, 1000),
  };
  if (!cfg.purposes.length || !cfg.sources.length || !cfg.payMethods.length) fail(400, 'القوائم لا يمكن أن تكون فارغة');
  await kvPut(ctx.env, cfgKey(ctx.co), cfg);
  await audit(ctx, 'xcfg.update', null, { limits: lim });
  return json({ ok: true });
});

// ---------- customers ----------
const CUST_FIELDS = ['name', 'name_en', 'nat', 'id_type', 'id_no', 'id_exp', 'dob', 'phone', 'addr', 'job', 'employer', 'income', 'risk', 'note'];
function cleanCust(b) {
  const c = {};
  for (const f of CUST_FIELDS) c[f] = s(b[f], f === 'note' || f === 'addr' ? 300 : 80);
  if (!c.name) fail(400, 'اسم العميل مطلوب');
  c.id_no = c.id_no.replace(/\s/g, '').toUpperCase();
  c.phone = c.phone.replace(/[^\d+]/g, '');
  for (const f of ['id_exp', 'dob']) if (c[f] && !validDate(c[f])) fail(400, 'تاريخ غير صالح');
  if (!['low', 'medium', 'high'].includes(c.risk)) c.risk = 'low';
  return c;
}
function kycProblems(c, cfg) {
  const p = [];
  const miss = [['nat', 'الجنسية'], ['id_type', 'نوع الهوية'], ['id_no', 'رقم الهوية'], ['id_exp', 'تاريخ انتهاء الهوية'], ['phone', 'الهاتف']]
    .filter(([f]) => !c[f]).map(([, l]) => l);
  if (miss.length) p.push(`بيانات ناقصة: ${miss.join('، ')}`);
  if (c.id_exp && c.id_exp < today() && cfg.limits.blockExpiredId) p.push('هوية العميل منتهية');
  if (!c.active) p.push('العميل موقوف');
  return p;
}

on('GET', '/api/customers', async (ctx) => {
  need(ctx, 'cust.view');
  const q = s(ctx.url.searchParams.get('q'), 60);
  let r;
  if (q) {
    const like = `%${q.replace(/[%_]/g, '')}%`;
    r = await ctx.env.DB.prepare(`SELECT * FROM v2_customers WHERE co=?1
      AND (name LIKE ?2 OR name_en LIKE ?2 OR id_no LIKE ?2 OR phone LIKE ?2 OR id = ?3) ORDER BY upd DESC LIMIT 50`)
      .bind(ctx.co, like, q.toUpperCase()).all();
  } else {
    r = await ctx.env.DB.prepare('SELECT * FROM v2_customers WHERE co=? ORDER BY upd DESC LIMIT 50').bind(ctx.co).all();
  }
  return json({ items: r.results });
});

on('GET', '/api/customers/:id', async (ctx, { id }) => {
  need(ctx, 'cust.view');
  const c = await ctx.env.DB.prepare('SELECT * FROM v2_customers WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!c) fail(404, 'العميل غير موجود');
  const cfg = await getCfg(ctx);
  const [benes, trx, usage] = await Promise.all([
    ctx.env.DB.prepare('SELECT * FROM v2_benes WHERE co=? AND cust=? AND active=1 ORDER BY at DESC').bind(ctx.co, id).all(),
    has(ctx, 'trx.view')
      ? ctx.env.DB.prepare('SELECT id,no,cur,fc,kwd,total,st,at,snap FROM v2_transfers WHERE co=? AND cust=? ORDER BY at DESC LIMIT 30').bind(ctx.co, id).all()
      : { results: [] },
    usageOf(ctx, id),
  ]);
  return json({
    customer: c, benes: benes.results, usage, kyc: kycProblems(c, cfg),
    transfers: trx.results.map((t) => ({ ...t, ben: JSON.parse(t.snap).ben?.name, snap: undefined })),
  });
});

on('POST', '/api/customers', async (ctx) => {
  need(ctx, 'cust.edit');
  const c = cleanCust(await body(ctx.req));
  if (c.id_no) {
    const dup = await ctx.env.DB.prepare('SELECT id, name FROM v2_customers WHERE co=? AND id_no=?').bind(ctx.co, c.id_no).first();
    if (dup) fail(409, `رقم الهوية مسجل للعميل ${dup.name} (${dup.id})`);
  }
  const id = 'C' + (await nextNo(ctx, 'cust'));
  await ctx.env.DB.prepare(`INSERT INTO v2_customers (co,id,${CUST_FIELDS.join(',')},active,"by",at,upd) VALUES (?,?,${CUST_FIELDS.map(() => '?').join(',')},1,?,?,?)`)
    .bind(ctx.co, id, ...CUST_FIELDS.map((f) => c[f]), ctx.user.u, now(), now()).run();
  await audit(ctx, 'cust.create', id, { name: c.name });
  return json({ ok: true, id });
});

on('PUT', '/api/customers/:id', async (ctx, { id }) => {
  need(ctx, 'cust.edit');
  const b = await body(ctx.req);
  const old = await ctx.env.DB.prepare('SELECT * FROM v2_customers WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!old) fail(404, 'العميل غير موجود');
  const c = cleanCust(b);
  if (c.id_no && c.id_no !== old.id_no) {
    const dup = await ctx.env.DB.prepare('SELECT id, name FROM v2_customers WHERE co=? AND id_no=? AND id<>?').bind(ctx.co, c.id_no, id).first();
    if (dup) fail(409, `رقم الهوية مسجل للعميل ${dup.name} (${dup.id})`);
  }
  const active = b.active === undefined ? old.active : (b.active ? 1 : 0);
  await ctx.env.DB.prepare(`UPDATE v2_customers SET ${CUST_FIELDS.map((f) => f + '=?').join(',')}, active=?, upd=? WHERE co=? AND id=?`)
    .bind(...CUST_FIELDS.map((f) => c[f]), active, now(), ctx.co, id).run();
  const changed = CUST_FIELDS.filter((f) => (old[f] || '') !== c[f]);
  await audit(ctx, 'cust.update', id, { changed });
  return json({ ok: true });
});

// beneficiaries
const BEN_FIELDS = ['name', 'country', 'cur', 'method', 'bank', 'acct', 'branch', 'swift', 'phone', 'relation'];
function cleanBen(b) {
  const x = {};
  for (const f of BEN_FIELDS) x[f] = s(b[f], 80);
  if (!x.name) fail(400, 'اسم المستفيد مطلوب');
  x.cur = x.cur.toUpperCase();
  if (x.cur && !/^[A-Z]{3}$/.test(x.cur)) fail(400, 'رمز العملة غير صالح');
  if (!['bank', 'cash', 'wallet'].includes(x.method)) x.method = 'bank';
  x.acct = x.acct.replace(/\s/g, '').toUpperCase();
  if (x.method === 'bank' && (!x.bank || !x.acct)) fail(400, 'اسم البنك ورقم الحساب مطلوبان للتحويل البنكي');
  if (x.method === 'wallet' && !x.phone && !x.acct) fail(400, 'رقم المحفظة مطلوب');
  return x;
}
on('POST', '/api/customers/:id/benes', async (ctx, { id }) => {
  need(ctx, 'cust.edit');
  const c = await ctx.env.DB.prepare('SELECT id FROM v2_customers WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!c) fail(404, 'العميل غير موجود');
  const x = cleanBen(await body(ctx.req));
  const bid = 'B' + (await nextNo(ctx, 'ben'));
  await ctx.env.DB.prepare(`INSERT INTO v2_benes (co,id,cust,${BEN_FIELDS.join(',')},active,"by",at) VALUES (?,?,?,${BEN_FIELDS.map(() => '?').join(',')},1,?,?)`)
    .bind(ctx.co, bid, id, ...BEN_FIELDS.map((f) => x[f]), ctx.user.u, now()).run();
  await audit(ctx, 'ben.create', bid, { cust: id, name: x.name });
  return json({ ok: true, id: bid });
});
on('PUT', '/api/benes/:id', async (ctx, { id }) => {
  need(ctx, 'cust.edit');
  const b = await body(ctx.req);
  const old = await ctx.env.DB.prepare('SELECT * FROM v2_benes WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!old) fail(404, 'المستفيد غير موجود');
  if (b.remove) {
    await ctx.env.DB.prepare('UPDATE v2_benes SET active=0 WHERE co=? AND id=?').bind(ctx.co, id).run();
    await audit(ctx, 'ben.remove', id);
    return json({ ok: true });
  }
  const x = cleanBen(b);
  await ctx.env.DB.prepare(`UPDATE v2_benes SET ${BEN_FIELDS.map((f) => f + '=?').join(',')} WHERE co=? AND id=?`)
    .bind(...BEN_FIELDS.map((f) => x[f]), ctx.co, id).run();
  await audit(ctx, 'ben.update', id);
  return json({ ok: true });
});

// ---------- pricing ----------
async function rateList(ctx) {
  const live = ctx.env.RATES_WRITE_LIVE === '1';
  const d = (!live && (await kvGet(ctx.env, v2Key(ctx.co)))) || (await kvGet(ctx.env, liveKey(ctx.co)));
  return d?.list || [];
}
function pickTier(cur, agent, fcAmt) {
  const ag = String(agent || '').toUpperCase();
  let tiers = cur.tiers.filter((t) => String(t.agent).toUpperCase() === ag && parseFloat(t.from) > 0);
  if (!tiers.length) tiers = cur.tiers.filter((t) => /^ALL/i.test(t.agent) && parseFloat(t.from) > 0);
  if (!tiers.length) tiers = cur.tiers.filter((t) => parseFloat(t.from) > 0);
  if (!tiers.length) fail(400, `لا يوجد سعر للعملة ${cur.cur}`);
  const lim = (t) => (t.upTo ? parseFloat(t.upTo) : Infinity);
  tiers.sort((a, b) => lim(a) - lim(b));
  return tiers.find((t) => fcAmt == null || fcAmt <= lim(t)) || tiers[tiers.length - 1];
}
async function quote(ctx, b, cfg) {
  const list = await rateList(ctx);
  const cur = list.find((c) => c.cur === s(b.cur, 3).toUpperCase());
  if (!cur) fail(400, 'العملة غير موجودة في قائمة الأسعار');
  const byFc = b.fc != null && b.fc !== '';
  let fc, kwd, tier;
  if (byFc) {
    fc = r2(num(b.fc, 'المبلغ'));
    tier = pickTier(cur, b.agent, fc);
    kwd = r3(fc / parseFloat(tier.from));
  } else {
    kwd = r3(num(b.kwd, 'المبلغ بالدينار'));
    tier = pickTier(cur, b.agent, kwd * parseFloat(pickTier(cur, b.agent, null).from));
    fc = r2(kwd * parseFloat(tier.from));
  }
  const rate = parseFloat(tier.from);
  if (kwd < 0.001) fail(400, 'المبلغ صغير جداً');
  const fee = r3(tier.comm !== '' && tier.comm != null && !isNaN(parseFloat(tier.comm)) ? parseFloat(tier.comm) : cfg.limits.defaultFee);
  const agents = [...new Set(cur.tiers.map((t) => t.agent))];
  return { cur: cur.cur, agent: tier.agent, agents, rate, fc, kwd, fee, total: r3(kwd + fee) };
}
async function usageOf(ctx, cust) {
  const t = today();
  const d0 = dayStart(t);
  const m0 = dayStart(t.slice(0, 8) + '01');
  const r = await ctx.env.DB.prepare(
    `SELECT COALESCE(SUM(CASE WHEN at>=? THEN kwd END),0) day, COALESCE(SUM(kwd),0) month, COUNT(CASE WHEN at>=? THEN 1 END) dayN
     FROM v2_transfers WHERE co=? AND cust=? AND st='done' AND at>=?`
  ).bind(d0, d0, ctx.co, cust, m0).first();
  return { day: r3(r.day), month: r3(r.month), dayN: r.dayN };
}
function limitViolations(q, usage, cfg) {
  const L = cfg.limits, v = [];
  if (L.perTxn && q.kwd > L.perTxn) v.push(`المبلغ ${q.kwd} د.ك يتجاوز حد الحوالة الواحدة ${L.perTxn} د.ك`);
  if (L.daily && usage.day + q.kwd > L.daily) v.push(`يتجاوز الحد اليومي للعميل ${L.daily} د.ك (المستخدم اليوم ${usage.day})`);
  if (L.monthly && usage.month + q.kwd > L.monthly) v.push(`يتجاوز الحد الشهري للعميل ${L.monthly} د.ك (المستخدم هذا الشهر ${usage.month})`);
  return v;
}

on('POST', '/api/transfers/quote', async (ctx) => {
  need(ctx, 'trx.create');
  const b = await body(ctx.req);
  const cfg = await getCfg(ctx);
  const q = await quote(ctx, b, cfg);
  let usage = null, violations = [];
  if (b.cust) { usage = await usageOf(ctx, s(b.cust, 20)); violations = limitViolations(q, usage, cfg); }
  return json({ ...q, usage, violations, needDecl: q.kwd >= cfg.limits.declAbove, canOverride: has(ctx, 'trx.override') });
});

// ---------- transfers ----------
on('POST', '/api/transfers', async (ctx) => {
  need(ctx, 'trx.create');
  const b = await body(ctx.req);
  const cfg = await getCfg(ctx);
  const cust = await ctx.env.DB.prepare('SELECT * FROM v2_customers WHERE co=? AND id=?').bind(ctx.co, s(b.cust, 20)).first();
  if (!cust) fail(400, 'اختر العميل');
  const kyc = kycProblems(cust, cfg);
  if (kyc.length) fail(400, kyc.join(' — '));
  const ben = await ctx.env.DB.prepare('SELECT * FROM v2_benes WHERE co=? AND id=? AND cust=? AND active=1').bind(ctx.co, s(b.ben, 20), cust.id).first();
  if (!ben) fail(400, 'اختر المستفيد');
  const q = await quote(ctx, b, cfg);
  if (b.rate != null && Math.abs(parseFloat(b.rate) - q.rate) > 1e-9) fail(409, `تغيّر السعر إلى ${q.rate}. راجع المبلغ وأعد الإرسال`);
  if (ben.cur && ben.cur !== q.cur) fail(400, `عملة المستفيد ${ben.cur} لا تطابق عملة الحوالة ${q.cur}`);
  const purpose = s(b.purpose, 60), src = s(b.src, 60), pay = s(b.pay, 30);
  if (!purpose) fail(400, 'اختر الغرض من التحويل');
  if (!src) fail(400, 'اختر مصدر الأموال');
  if (!pay) fail(400, 'اختر طريقة الدفع');
  const needDecl = q.kwd >= cfg.limits.declAbove;
  if (needDecl && !b.decl) fail(400, 'يجب أن يوقّع العميل إقرار الهوية ومصدر الأموال');
  const usage = await usageOf(ctx, cust.id);
  const v = limitViolations(q, usage, cfg);
  let override = null;
  if (v.length) {
    if (!b.override) return json({ error: 'الحوالة تتجاوز الحدود', violations: v }, 422);
    if (!has(ctx, 'trx.override')) fail(403, 'تجاوز الحدود يحتاج صلاحية مدير');
    const reason = s(b.overrideReason, 200);
    if (!reason) fail(400, 'اكتب سبب تجاوز الحدود');
    override = JSON.stringify({ by: ctx.user.u, reason, v });
  }
  const no = await nextNo(ctx, 'trx');
  const id = 'T' + String(no).padStart(6, '0');
  const snap = {
    cust: { id: cust.id, name: cust.name, name_en: cust.name_en, nat: cust.nat, id_type: cust.id_type, id_no: cust.id_no, id_exp: cust.id_exp, phone: cust.phone, addr: cust.addr, job: cust.job },
    ben: Object.fromEntries(['id', ...BEN_FIELDS].map((f) => [f, ben[f]])),
    company: cfg.company, declText: needDecl || b.decl ? cfg.declText : '', cashier: ctx.user.name,
  };
  await ctx.env.DB.prepare(`INSERT INTO v2_transfers (co,id,no,cust,ben,snap,agent,cur,fc,rate,kwd,fee,total,pay,pay_ref,purpose,src,decl,override,st,br,"by",at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'done',?,?,?)`)
    .bind(ctx.co, id, no, cust.id, ben.id, JSON.stringify(snap), q.agent, q.cur, q.fc, q.rate, q.kwd, q.fee, q.total, pay, s(b.pay_ref, 60),
      purpose, src, b.decl ? 1 : 0, override, ctx.user.br || '', ctx.user.u, now()).run();
  await audit(ctx, 'trx.create', id, { cust: cust.id, cur: q.cur, fc: q.fc, kwd: q.kwd, override: !!override });
  return json({ ok: true, id });
});

const trxOut = (t) => ({ ...t, snap: JSON.parse(t.snap), override: t.override ? JSON.parse(t.override) : null });
function rangeOf(ctx) {
  const p = ctx.url.searchParams;
  const from = validDate(p.get('from') || '') ? p.get('from') : today();
  const to = validDate(p.get('to') || '') ? p.get('to') : from;
  return { from, to, a: dayStart(from), b: dayStart(to) + 86400000 };
}

on('GET', '/api/transfers', async (ctx) => {
  need(ctx, 'trx.view');
  const { from, to, a, b } = rangeOf(ctx);
  const q = s(ctx.url.searchParams.get('q'), 60);
  let sql = 'SELECT * FROM v2_transfers WHERE co=? AND at>=? AND at<?';
  const args = [ctx.co, a, b];
  if (q) { sql += ' AND (id = ? OR snap LIKE ?)'; args.push(q.toUpperCase(), `%${q.replace(/[%_"\\]/g, '')}%`); }
  const st = ctx.url.searchParams.get('st');
  if (st === 'done' || st === 'cancelled') { sql += ' AND st=?'; args.push(st); }
  sql += ' ORDER BY at DESC LIMIT 500';
  const r = await ctx.env.DB.prepare(sql).bind(...args).all();
  return json({ from, to, items: r.results.map(trxOut) });
});

on('GET', '/api/transfers/:id', async (ctx, { id }) => {
  need(ctx, 'trx.view');
  const t = await ctx.env.DB.prepare('SELECT * FROM v2_transfers WHERE co=? AND id=?').bind(ctx.co, id).first();
  if (!t) fail(404, 'الحوالة غير موجودة');
  return json(trxOut(t));
});

on('POST', '/api/transfers/:id/cancel', async (ctx, { id }) => {
  need(ctx, 'trx.cancel');
  const reason = s((await body(ctx.req)).reason, 200);
  if (!reason) fail(400, 'اكتب سبب الإلغاء');
  const r = await ctx.env.DB.prepare("UPDATE v2_transfers SET st='cancelled', cby=?, cat=?, creason=? WHERE co=? AND id=? AND st='done'")
    .bind(ctx.user.u, now(), reason, ctx.co, id).run();
  if (!r.meta.changes) fail(400, 'الحوالة غير موجودة أو ملغاة مسبقاً');
  await audit(ctx, 'trx.cancel', id, { reason });
  return json({ ok: true });
});

// ---------- currency exchange (cash) ----------
const fxKey = (co) => `v2:co:${co}:fxrates`;
on('GET', '/api/fxrates', async (ctx) => {
  needAny(ctx, 'fx.create', 'rates.view');
  return json((await kvGet(ctx.env, fxKey(ctx.co))) || { list: [], at: null, by: null });
});
on('PUT', '/api/fxrates', async (ctx) => {
  need(ctx, 'rates.edit');
  const b = await body(ctx.req);
  if (!Array.isArray(b.list) || b.list.length > 60) fail(400, 'قائمة غير صالحة');
  const seen = new Set();
  const list = b.list.map((x) => {
    const cur = s(x.cur, 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur) || seen.has(cur)) fail(400, `رمز عملة غير صالح أو مكرر: ${cur}`);
    seen.add(cur);
    const buy = num(x.buy, `سعر الشراء ${cur}`), sell = num(x.sell, `سعر البيع ${cur}`);
    if (buy > sell) fail(400, `سعر الشراء أعلى من سعر البيع في ${cur}`);
    return { cur, name: s(x.name, 30), buy, sell };
  });
  await kvPut(ctx.env, fxKey(ctx.co), { list, at: new Date().toISOString(), by: ctx.user.name });
  await audit(ctx, 'fxrates.update', null, { list: list.map((x) => `${x.cur} ${x.buy}/${x.sell}`) });
  return json({ ok: true });
});

on('POST', '/api/fx', async (ctx) => {
  need(ctx, 'fx.create');
  const b = await body(ctx.req);
  const cfg = await getCfg(ctx);
  const kind = b.kind === 'buy' ? 'buy' : b.kind === 'sell' ? 'sell' : fail(400, 'نوع العملية غير صالح');
  const fx = (await kvGet(ctx.env, fxKey(ctx.co)))?.list || [];
  const c = fx.find((x) => x.cur === s(b.cur, 3).toUpperCase());
  if (!c) fail(400, 'العملة غير موجودة في أسعار الصرف');
  const rate = kind === 'buy' ? c.buy : c.sell;
  if (b.rate != null && Math.abs(parseFloat(b.rate) - rate) > 1e-9) fail(409, `تغيّر السعر إلى ${rate}`);
  const fc = r2(num(b.fc, 'المبلغ'));
  const kwd = r3(fc * rate);
  let cust = null, cname = s(b.cname, 80);
  if (b.cust) {
    cust = await ctx.env.DB.prepare('SELECT * FROM v2_customers WHERE co=? AND id=?').bind(ctx.co, s(b.cust, 20)).first();
    if (!cust) fail(400, 'العميل غير موجود');
    const kyc = kycProblems(cust, cfg);
    if (kwd >= cfg.limits.fxIdAbove && kyc.length) fail(400, kyc.join(' — '));
    cname = cust.name;
  } else if (kwd >= cfg.limits.fxIdAbove) fail(400, `العمليات من ${cfg.limits.fxIdAbove} د.ك وأكثر تحتاج تسجيل العميل وهويته`);
  const no = await nextNo(ctx, 'fx');
  const id = 'X' + String(no).padStart(6, '0');
  await ctx.env.DB.prepare('INSERT INTO v2_fx (co,id,no,kind,cust,cname,cur,fc,rate,kwd,st,br,"by",at) VALUES (?,?,?,?,?,?,?,?,?,?,\'done\',?,?,?)')
    .bind(ctx.co, id, no, kind, cust?.id || null, cname, c.cur, fc, rate, kwd, ctx.user.br || '', ctx.user.u, now()).run();
  await audit(ctx, 'fx.create', id, { kind, cur: c.cur, fc, kwd });
  return json({ ok: true, id, kind, cur: c.cur, fc, rate, kwd, cname, at: now(), company: cfg.company, cashier: ctx.user.name });
});

on('GET', '/api/fx', async (ctx) => {
  needAny(ctx, 'fx.create', 'trx.view');
  const { from, to, a, b } = rangeOf(ctx);
  const r = await ctx.env.DB.prepare('SELECT * FROM v2_fx WHERE co=? AND at>=? AND at<? ORDER BY at DESC LIMIT 500').bind(ctx.co, a, b).all();
  return json({ from, to, items: r.results });
});

on('POST', '/api/fx/:id/cancel', async (ctx, { id }) => {
  need(ctx, 'trx.cancel');
  const reason = s((await body(ctx.req)).reason, 200);
  if (!reason) fail(400, 'اكتب سبب الإلغاء');
  const r = await ctx.env.DB.prepare("UPDATE v2_fx SET st='cancelled', cby=?, cat=?, creason=? WHERE co=? AND id=? AND st='done'")
    .bind(ctx.user.u, now(), reason, ctx.co, id).run();
  if (!r.meta.changes) fail(400, 'العملية غير موجودة أو ملغاة مسبقاً');
  await audit(ctx, 'fx.cancel', id, { reason });
  return json({ ok: true });
});

// ---------- till / day summary ----------
on('GET', '/api/till', async (ctx) => {
  needAny(ctx, 'trx.view', 'fx.create');
  const { from, to, a, b } = rangeOf(ctx);
  const u = ctx.url.searchParams.get('u');
  const byU = u ? ' AND "by"=?' : '';
  const args = (x) => (u ? [...x, s(u, 32)] : x);
  const [t, tc, f] = await Promise.all([
    ctx.env.DB.prepare(`SELECT pay, cur, COUNT(*) n, SUM(fc) fc, SUM(kwd) kwd, SUM(fee) fee, SUM(total) total FROM v2_transfers WHERE co=? AND at>=? AND at<? AND st='done'${byU} GROUP BY pay, cur`).bind(...args([ctx.co, a, b])).all(),
    ctx.env.DB.prepare(`SELECT COUNT(*) n FROM v2_transfers WHERE co=? AND at>=? AND at<? AND st='cancelled'${byU}`).bind(...args([ctx.co, a, b])).first(),
    ctx.env.DB.prepare(`SELECT kind, cur, COUNT(*) n, SUM(fc) fc, SUM(kwd) kwd FROM v2_fx WHERE co=? AND at>=? AND at<? AND st='done'${byU} GROUP BY kind, cur`).bind(...args([ctx.co, a, b])).all(),
  ]);
  return json({ from, to, transfers: t.results, cancelled: tc.n, fx: f.results });
});
