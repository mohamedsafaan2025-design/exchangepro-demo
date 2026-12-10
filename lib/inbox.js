// Phase 4 routes: inbox on the EXISTING tables (ibx_conv, ibx_msg, ibx_media, ibx_ev) shared with the current site.
// Sending to customers is NOT done here (needs the current site's Meta / WhatsApp connection).
// Changes to conversation state (notes, assignment, done, read) need IBX_WRITE = "1".
import { fail, json, now, audit, body, need, kvGet, permsOf, on } from './core.js';

const s = (x, n = 120) => String(x ?? '').trim().slice(0, n);
const has = (ctx, p) => permsOf(ctx.user).includes(p);
const pj = (v, d = null) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const digits = (p) => String(p || '').replace(/\D/g, '');
const tail8 = (p) => digits(p).slice(-8);
const CH = { wa: 'واتساب', fb: 'فيسبوك', ig: 'إنستقرام', igc: 'تعليقات إنستقرام', fbc: 'تعليقات فيسبوك' };

function needWrite(ctx) {
  need(ctx, 'ibx.reply');
  if (ctx.env.IBX_WRITE !== '1') fail(403, 'تعديل المحادثات مقفل في هذه النسخة التجريبية حتى لا يتأثر صندوق الرسائل الحالي (IBX_WRITE)');
}
async function getConv(ctx, cid) {
  const c = await ctx.env.DB.prepare('SELECT * FROM ibx_conv WHERE co=? AND cid=?').bind(ctx.co, cid).first();
  if (!c) fail(404, 'المحادثة غير موجودة');
  return c;
}
// customers linked explicitly (v2_ibx_link) or matched by the last 8 digits of the phone
async function linkedCustomers(ctx, convs) {
  const out = {};
  if (!convs.length) return out;
  const DB = ctx.env.DB;
  const cids = convs.map((c) => c.cid);
  const ph = [...new Set(convs.map((c) => tail8(c.phone || (c.cid.startsWith('wa:') ? c.cid.slice(3) : ''))).filter((x) => x.length === 8))];
  const [links, byPhone] = await Promise.all([
    DB.prepare(`SELECT l.cid, c.id, c.name, c.phone FROM v2_ibx_link l JOIN v2_customers c ON c.co=l.co AND c.id=l.cust WHERE l.co=? AND l.cid IN (${cids.map(() => '?').join(',')})`).bind(ctx.co, ...cids).all().catch(() => ({ results: [] })),
    ph.length ? DB.prepare(`SELECT id, name, phone FROM v2_customers WHERE co=? AND substr(phone, -8) IN (${ph.map(() => '?').join(',')})`).bind(ctx.co, ...ph).all().catch(() => ({ results: [] })) : { results: [] },
  ]);
  for (const c of convs) {
    const l = links.results.find((x) => x.cid === c.cid);
    if (l) { out[c.cid] = { id: l.id, name: l.name, how: 'link' }; continue; }
    const t = tail8(c.phone || (c.cid.startsWith('wa:') ? c.cid.slice(3) : ''));
    const m = t.length === 8 && byPhone.results.find((x) => tail8(x.phone) === t);
    if (m) out[c.cid] = { id: m.id, name: m.name, how: 'phone' };
  }
  return out;
}
const convOut = (c, cust) => ({
  cid: c.cid, ch: c.ch, chName: CH[c.ch] || c.ch, name: c.name || c.wname || c.phone || c.cid, wname: c.wname, phone: c.phone,
  last_at: c.last_at, last_txt: c.last_txt, last_dir: c.last_dir, unread: c.unread, who: c.who, tag: c.tag, note: c.note, done: !!c.done, snz: c.snz, cust: cust || null,
});

on('GET', '/api/ibx/meta', async (ctx) => {
  need(ctx, 'ibx.view');
  const [quick, cfg, agents] = await Promise.all([
    kvGet(ctx.env, `co:${ctx.co}:ibx:quick`), kvGet(ctx.env, 'ibx:cfg'),
    ctx.env.DB.prepare("SELECT who, COUNT(*) n FROM ibx_conv WHERE co=? AND who IS NOT NULL AND who<>'' GROUP BY who").bind(ctx.co).all(),
  ]);
  const users = await ctx.env.DB.prepare('SELECT u, name FROM v2_users WHERE co=? AND active=1').bind(ctx.co).all();
  return json({
    channels: CH, sla: cfg?.sla || 15, writable: ctx.env.IBX_WRITE === '1',
    quick: (quick || []).map((q) => ({ t: q.t, txt: q.ar || q.txt || q.t, g: q.g || '' })),
    agents: [...new Set([...agents.results.map((a) => a.who), ...users.results.map((u) => u.u)])].sort(),
    me: ctx.user.u,
  });
});

on('GET', '/api/ibx/convs', async (ctx) => {
  need(ctx, 'ibx.view');
  const p = ctx.url.searchParams;
  let sql = 'SELECT * FROM ibx_conv WHERE co=? AND (hid IS NULL OR hid=0)';
  const a = [ctx.co];
  const f = p.get('f') || 'open';
  if (f === 'open') sql += ' AND done=0';
  else if (f === 'unread') sql += ' AND done=0 AND unread>0';
  else if (f === 'mine') { sql += ' AND done=0 AND who=?'; a.push(ctx.user.u); }
  else if (f === 'none') sql += " AND done=0 AND (who IS NULL OR who='')";
  else if (f === 'wait') { sql += " AND done=0 AND last_dir='in'"; }
  else if (f === 'done') sql += ' AND done=1';
  if (p.get('ch')) { sql += ' AND ch=?'; a.push(s(p.get('ch'), 5)); }
  const q = s(p.get('q'), 40);
  if (q) { const l = `%${q.replace(/[%_]/g, '')}%`; sql += ' AND (name LIKE ? OR wname LIKE ? OR phone LIKE ? OR last_txt LIKE ?)'; a.push(l, l, l, l); }
  const before = parseInt(p.get('before') || '0', 10);
  if (before) { sql += ' AND last_at<?'; a.push(before); }
  sql += ' ORDER BY last_at DESC LIMIT 60';
  const [r, counts] = await Promise.all([
    ctx.env.DB.prepare(sql).bind(...a).all(),
    ctx.env.DB.prepare(`SELECT SUM(done=0) open, SUM(done=0 AND unread>0) unread, SUM(done=0 AND who=?) mine,
      SUM(done=0 AND (who IS NULL OR who='')) none, SUM(done=0 AND last_dir='in') wait FROM ibx_conv WHERE co=? AND (hid IS NULL OR hid=0)`).bind(ctx.user.u, ctx.co).first(),
  ]);
  const cust = await linkedCustomers(ctx, r.results);
  return json({ items: r.results.map((c) => convOut(c, cust[c.cid])), counts, more: r.results.length === 60 });
});

on('GET', '/api/ibx/convs/:cid', async (ctx, { cid }) => {
  need(ctx, 'ibx.view');
  const c = await getConv(ctx, cid);
  const before = parseInt(ctx.url.searchParams.get('before') || '0', 10);
  const m = await ctx.env.DB.prepare(`SELECT id, dir, kind, txt, media, at, "by", st, err FROM ibx_msg WHERE co=? AND cid=?${before ? ' AND id<?' : ''} ORDER BY id DESC LIMIT 80`)
    .bind(...(before ? [ctx.co, cid, before] : [ctx.co, cid])).all();
  const cust = (await linkedCustomers(ctx, [c]))[cid] || null;
  let trx = [];
  if (cust && has(ctx, 'trx.view')) {
    trx = (await ctx.env.DB.prepare('SELECT id, cur, fc, total, st, at FROM v2_transfers WHERE co=? AND cust=? ORDER BY at DESC LIMIT 5').bind(ctx.co, cust.id).all().catch(() => ({ results: [] }))).results;
  }
  return json({
    conv: convOut(c, cust), trx, more: m.results.length === 80,
    msgs: m.results.reverse().map((x) => {
      const md = pj(x.media);
      return { id: x.id, dir: x.dir, kind: x.kind, txt: x.txt, at: x.at, by: x.by, st: x.st, err: x.err,
        media: md ? { mime: md.mime || '', name: md.name || '', url: md.url && /^https:\/\//.test(md.url) ? md.url : null, local: !md.url } : null };
    }),
  });
});

const SAFE_INLINE = /^(image\/(jpeg|png|webp|gif)|audio\/(ogg|mpeg|mp4|aac)|video\/mp4|application\/pdf)$/;
on('GET', '/api/ibx/media/:id', async (ctx, { id }) => {
  need(ctx, 'ibx.view');
  const r = await ctx.env.DB.prepare('SELECT data FROM ibx_media WHERE co=? AND id=?').bind(ctx.co, parseInt(id, 10) || 0).first();
  if (!r?.data) fail(404, 'الملف غير موجود');
  const m = /^data:([\w./+-]+)(?:;[\w=-]+)*;base64,(.*)$/s.exec(r.data);
  if (!m) fail(415, 'صيغة غير مدعومة');
  const bin = Uint8Array.from(atob(m[2]), (ch) => ch.charCodeAt(0));
  const inline = SAFE_INLINE.test(m[1]);
  return new Response(bin, { headers: {
    'content-type': inline ? m[1] : 'application/octet-stream', 'content-disposition': inline ? 'inline' : `attachment; filename="file-${id}"`,
    'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff',
  } });
});

// ---------- state changes (shared with the current inbox) ----------
on('PUT', '/api/ibx/convs/:cid', async (ctx, { cid }) => {
  needWrite(ctx);
  const b = await body(ctx.req);
  const c = await getConv(ctx, cid);
  const who = b.who === undefined ? c.who : s(b.who, 40) || null;
  const tag = b.tag === undefined ? c.tag : s(b.tag, 40) || null;
  const done = b.done === undefined ? c.done : (b.done ? 1 : 0);
  const unread = b.read ? 0 : c.unread;
  const stmts = [ctx.env.DB.prepare('UPDATE ibx_conv SET who=?, tag=?, done=?, unread=?, ver=? WHERE co=? AND cid=?').bind(who, tag, done, unread, now(), ctx.co, cid)];
  if (done !== c.done) stmts.push(ctx.env.DB.prepare('INSERT INTO ibx_ev (co,cid,k,"by",v,at) VALUES (?,?,?,?,?,?)').bind(ctx.co, cid, 'done', ctx.user.u, done, now()));
  await ctx.env.DB.batch(stmts);
  if (who !== c.who || done !== c.done) await audit(ctx, 'ibx.update', cid, { who, done: !!done });
  return json({ ok: true });
});

on('POST', '/api/ibx/convs/:cid/note', async (ctx, { cid }) => {
  needWrite(ctx);
  const txt = s((await body(ctx.req)).txt, 2000);
  if (!txt) fail(400, 'اكتب الملاحظة');
  await getConv(ctx, cid);
  const t = now();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO ibx_msg (co,cid,dir,kind,txt,at,"by",st) VALUES (?,?,?,?,?,?,?,?)').bind(ctx.co, cid, 'note', 'note', txt, t, ctx.user.name, 'ok'),
    ctx.env.DB.prepare('UPDATE ibx_conv SET ver=? WHERE co=? AND cid=?').bind(t, ctx.co, cid),
  ]);
  return json({ ok: true });
});

// link a conversation to a v2 customer (v2 table only: safe online)
on('PUT', '/api/ibx/convs/:cid/link', async (ctx, { cid }) => {
  need(ctx, 'cust.edit');
  const b = await body(ctx.req);
  await getConv(ctx, cid);
  if (!b.cust) {
    await ctx.env.DB.prepare('DELETE FROM v2_ibx_link WHERE co=? AND cid=?').bind(ctx.co, cid).run();
  } else {
    const c = await ctx.env.DB.prepare('SELECT id FROM v2_customers WHERE co=? AND id=?').bind(ctx.co, s(b.cust, 20)).first();
    if (!c) fail(404, 'العميل غير موجود');
    await ctx.env.DB.prepare('INSERT INTO v2_ibx_link (co,cid,cust,"by",at) VALUES (?,?,?,?,?) ON CONFLICT(co,cid) DO UPDATE SET cust=excluded.cust,"by"=excluded."by",at=excluded.at')
      .bind(ctx.co, cid, c.id, ctx.user.u, now()).run();
  }
  await audit(ctx, 'ibx.link', cid, { cust: b.cust || null });
  return json({ ok: true });
});

on('GET', '/api/ibx/stats', async (ctx) => {
  need(ctx, 'ibx.view');
  const cfg = (await kvGet(ctx.env, 'ibx:cfg')) || {};
  const sla = (cfg.sla || 15) * 60000;
  const [byWho, late, byCh] = await Promise.all([
    ctx.env.DB.prepare("SELECT COALESCE(NULLIF(who,''),'-') who, SUM(done=0) open, SUM(done=0 AND unread>0) unread FROM ibx_conv WHERE co=? AND (hid IS NULL OR hid=0) GROUP BY 1 ORDER BY open DESC").bind(ctx.co).all(),
    ctx.env.DB.prepare("SELECT COUNT(*) n FROM ibx_conv WHERE co=? AND done=0 AND last_dir='in' AND last_at<?").bind(ctx.co, now() - sla).first(),
    ctx.env.DB.prepare('SELECT ch, SUM(done=0) open FROM ibx_conv WHERE co=? GROUP BY ch').bind(ctx.co).all(),
  ]);
  return json({ sla: cfg.sla || 15, late: late.n, byWho: byWho.results, byCh: byCh.results });
});
