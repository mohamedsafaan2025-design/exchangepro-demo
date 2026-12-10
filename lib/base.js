// Phase 1 routes: setup, login, users, rates, audit, dashboard
import {
  PERMS, ROLES, sha256, rand, pbkdf2, safeEq, fail, json, now, cleanU, validU, validPass, permsOf, publicUser,
  audit, body, need, makeUserRow, usersCount, liveKey, v2Key, kvGet, kvPut, cleanList, diffChanges, sessionCookie, on,
  SESSION_HOURS, PBKDF2_ITER, MAX_BAD, LOCK_MIN,
} from './core.js';


on('GET', '/api/status', async (ctx) => json({ setup: (await usersCount(ctx)) === 0, co: ctx.co }));

on('POST', '/api/setup', async (ctx) => {
  const b = await body(ctx.req);
  if (!ctx.env.SETUP_KEY) fail(503, 'لم يتم ضبط مفتاح التهيئة SETUP_KEY');
  if (!safeEq(await sha256(String(b.key || '')), await sha256(ctx.env.SETUP_KEY))) fail(403, 'مفتاح التهيئة غير صحيح');
  if ((await usersCount(ctx)) > 0) fail(409, 'تمت التهيئة مسبقاً');
  const u = cleanU(b.u);
  if (!validU(u)) fail(400, 'اسم المستخدم: 3-32 حرف إنجليزي أو أرقام');
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const name = String(b.name || '').trim().slice(0, 60) || u;
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.prepare('INSERT INTO v2_users (co,u,name,role,salt,h,iter,"by",at) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(ctx.co, u, name, 'owner', p.salt, p.h, p.iter, 'setup', now()).run();
  ctx.user = { u };
  await audit(ctx, 'setup', u);
  return json({ ok: true });
});

on('POST', '/api/login', async (ctx) => {
  const b = await body(ctx.req);
  const u = cleanU(b.u);
  const pass = String(b.pass || '');
  const row = await ctx.env.DB.prepare('SELECT * FROM v2_users WHERE co = ? AND u = ?').bind(ctx.co, u).first();
  if (row && row.lock_until > now()) fail(423, `الحساب مقفل مؤقتاً. حاول بعد ${Math.ceil((row.lock_until - now()) / 60000)} دقيقة`);
  const h = await pbkdf2(pass, row?.salt || 'x'.repeat(32), row?.iter || PBKDF2_ITER);
  if (!row || !row.active || !safeEq(h, row.h)) {
    if (row) {
      const bad = row.bad + 1;
      const lock = bad >= MAX_BAD ? now() + LOCK_MIN * 60000 : 0;
      await ctx.env.DB.prepare('UPDATE v2_users SET bad = ?, lock_until = ? WHERE co = ? AND u = ?')
        .bind(lock ? 0 : bad, lock, ctx.co, u).run();
    }
    await audit(ctx, 'login.fail', u);
    fail(401, 'اسم المستخدم أو كلمة المرور غير صحيحة');
  }
  const token = rand(32);
  const exp = now() + SESSION_HOURS * 3600000;
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO v2_sessions (h,co,u,ip,ua,at,exp) VALUES (?,?,?,?,?,?,?)')
      .bind(await sha256(token), ctx.co, u, ctx.ip, (ctx.req.headers.get('user-agent') || '').slice(0, 200), now(), exp),
    ctx.env.DB.prepare('UPDATE v2_users SET bad = 0, lock_until = 0, last = ? WHERE co = ? AND u = ?').bind(now(), ctx.co, u),
    ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE exp < ?').bind(now()),
  ]);
  ctx.user = row;
  await audit(ctx, 'login', u);
  return json({ ok: true, user: publicUser(row) }, 200, { 'set-cookie': sessionCookie(token, SESSION_HOURS * 3600) });
});

on('POST', '/api/logout', async (ctx) => {
  if (ctx.sessionHash) await ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE h = ?').bind(ctx.sessionHash).run();
  if (ctx.user) await audit(ctx, 'logout', ctx.user.u);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
});

on('GET', '/api/me', async (ctx) => {
  need(ctx);
  return json({ user: publicUser(ctx.user), roles: ROLES, perms: PERMS, ratesLive: ctx.env.RATES_WRITE_LIVE === '1' });
});

on('POST', '/api/me/password', async (ctx) => {
  need(ctx);
  const b = await body(ctx.req);
  if (!safeEq(await pbkdf2(String(b.old || ''), ctx.user.salt, ctx.user.iter), ctx.user.h)) fail(400, 'كلمة المرور الحالية غير صحيحة');
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE v2_users SET salt=?, h=?, iter=?, must_change=0 WHERE co=? AND u=?').bind(p.salt, p.h, p.iter, ctx.co, ctx.user.u),
    ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE co=? AND u=? AND h<>?').bind(ctx.co, ctx.user.u, ctx.sessionHash),
  ]);
  await audit(ctx, 'password.change', ctx.user.u);
  return json({ ok: true });
});

// users
on('GET', '/api/users', async (ctx) => {
  need(ctx, 'users.manage');
  const { results } = await ctx.env.DB.prepare('SELECT * FROM v2_users WHERE co = ? ORDER BY active DESC, name').bind(ctx.co).all();
  return json({ users: results.map(publicUser) });
});

function checkRoleChange(ctx, role) {
  if (!(role in ROLES)) fail(400, 'دور غير صالح');
  if (role === 'owner' && ctx.user.role !== 'owner') fail(403, 'فقط المالك يمكنه تعيين مالك');
}
const cleanExtra = (x) => JSON.stringify((Array.isArray(x) ? x : []).filter((p) => p in PERMS));

on('POST', '/api/users', async (ctx) => {
  need(ctx, 'users.manage');
  const b = await body(ctx.req);
  const u = cleanU(b.u);
  if (!validU(u)) fail(400, 'اسم المستخدم: 3-32 حرف إنجليزي أو أرقام');
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const role = b.role || 'cashier';
  checkRoleChange(ctx, role);
  const exists = await ctx.env.DB.prepare('SELECT 1 FROM v2_users WHERE co=? AND u=?').bind(ctx.co, u).first();
  if (exists) fail(409, 'اسم المستخدم موجود');
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.prepare('INSERT INTO v2_users (co,u,name,role,perms,br,salt,h,iter,must_change,"by",at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)')
    .bind(ctx.co, u, String(b.name || u).trim().slice(0, 60), role, cleanExtra(b.extra), String(b.br || '').slice(0, 40), p.salt, p.h, p.iter, ctx.user.u, now()).run();
  await audit(ctx, 'user.create', u, { role });
  return json({ ok: true });
});

on('PUT', '/api/users/:u', async (ctx, { u }) => {
  need(ctx, 'users.manage');
  const b = await body(ctx.req);
  const row = await ctx.env.DB.prepare('SELECT * FROM v2_users WHERE co=? AND u=?').bind(ctx.co, u).first();
  if (!row) fail(404, 'المستخدم غير موجود');
  if (row.role === 'owner' && ctx.user.role !== 'owner') fail(403, 'لا يمكن تعديل حساب المالك');
  const role = b.role ?? row.role;
  if (role !== row.role) checkRoleChange(ctx, role);
  const active = b.active === undefined ? row.active : (b.active ? 1 : 0);
  if (u === ctx.user.u && (!active || role !== row.role)) fail(400, 'لا يمكنك تعطيل حسابك أو تغيير دورك');
  if (row.role === 'owner' && (role !== 'owner' || !active)) {
    const n = await ctx.env.DB.prepare("SELECT COUNT(*) n FROM v2_users WHERE co=? AND role='owner' AND active=1").bind(ctx.co).first();
    if (n.n <= 1) fail(400, 'يجب أن يبقى مالك واحد فعّال على الأقل');
  }
  const stmts = [ctx.env.DB.prepare('UPDATE v2_users SET name=?, role=?, perms=?, br=?, active=?, lock_until=? WHERE co=? AND u=?')
    .bind(String(b.name ?? row.name).trim().slice(0, 60), role, b.extra ? cleanExtra(b.extra) : row.perms,
      String(b.br ?? row.br ?? '').slice(0, 40), active, b.unlock ? 0 : row.lock_until, ctx.co, u)];
  if (!active) stmts.push(ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE co=? AND u=?').bind(ctx.co, u));
  await ctx.env.DB.batch(stmts);
  await audit(ctx, 'user.update', u, { role, active: !!active });
  return json({ ok: true });
});

on('POST', '/api/users/:u/reset', async (ctx, { u }) => {
  need(ctx, 'users.manage');
  const b = await body(ctx.req);
  if (!validPass(b.pass)) fail(400, 'كلمة المرور 8 أحرف على الأقل');
  const row = await ctx.env.DB.prepare('SELECT role FROM v2_users WHERE co=? AND u=?').bind(ctx.co, u).first();
  if (!row) fail(404, 'المستخدم غير موجود');
  if (row.role === 'owner' && ctx.user.role !== 'owner') fail(403, 'لا يمكن تعديل حساب المالك');
  const p = await makeUserRow(b.pass);
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE v2_users SET salt=?, h=?, iter=?, must_change=1, bad=0, lock_until=0 WHERE co=? AND u=?').bind(p.salt, p.h, p.iter, ctx.co, u),
    ctx.env.DB.prepare('DELETE FROM v2_sessions WHERE co=? AND u=?').bind(ctx.co, u),
  ]);
  await audit(ctx, 'user.reset', u);
  return json({ ok: true });
});

// rates
on('GET', '/api/rates', async (ctx) => {
  need(ctx, 'rates.view');
  const live = ctx.env.RATES_WRITE_LIVE === '1';
  const liveData = await kvGet(ctx.env, liveKey(ctx.co));
  const v2Data = live ? null : await kvGet(ctx.env, v2Key(ctx.co));
  const data = v2Data || liveData || { list: [], chg: {}, at: null, by: null };
  return json({ ...data, source: v2Data ? 'v2' : 'live', writesLive: live, liveAt: liveData?.at || null });
});

on('PUT', '/api/rates', async (ctx) => {
  need(ctx, 'rates.edit');
  const b = await body(ctx.req);
  const list = cleanList(b.list);
  const live = ctx.env.RATES_WRITE_LIVE === '1';
  const key = live ? liveKey(ctx.co) : v2Key(ctx.co);
  const prev = (await kvGet(ctx.env, key)) || (await kvGet(ctx.env, liveKey(ctx.co))) || { list: [], chg: {} };
  if (b.baseAt !== undefined && prev.at && b.baseAt !== prev.at) fail(409, 'تم تعديل الأسعار من مستخدم آخر. حدّث الصفحة وأعد المحاولة');
  const at = new Date().toISOString();
  const { chg, changed } = diffChanges(prev.list, list, prev.chg, at);
  const next = { list, chg, at, by: ctx.user.name };
  const vers = (await kvGet(ctx.env, key + ':vers')) || [];
  if (prev.list?.length) vers.unshift({ at: prev.at, by: prev.by, list: prev.list });
  await kvPut(ctx.env, key + ':vers', vers.slice(0, 20));
  await kvPut(ctx.env, key, next);
  await audit(ctx, 'rates.update', live ? 'live' : 'v2', { changed: changed.slice(0, 50) });
  return json({ ok: true, at, changed });
});

on('GET', '/api/rates/versions', async (ctx) => {
  need(ctx, 'rates.view');
  const key = ctx.env.RATES_WRITE_LIVE === '1' ? liveKey(ctx.co) : v2Key(ctx.co);
  let vers = await kvGet(ctx.env, key + ':vers');
  if (!vers) vers = (await kvGet(ctx.env, liveKey(ctx.co) + ':vers')) || [];
  return json({ versions: vers.map((v) => ({ at: v.at, by: v.by, list: v.list })) });
});

// audit + dashboard
on('GET', '/api/audit', async (ctx) => {
  need(ctx, 'audit.view');
  const limit = Math.min(500, Math.max(1, parseInt(ctx.url.searchParams.get('limit') || '100', 10) || 100));
  const { results } = await ctx.env.DB.prepare('SELECT at,u,act,ref,info,ip FROM v2_audit WHERE co=? ORDER BY id DESC LIMIT ?').bind(ctx.co, limit).all();
  return json({ items: results });
});

on('GET', '/api/dash', async (ctx) => {
  need(ctx, 'dash.view');
  const [emp, users, ibx] = await Promise.all([
    ctx.env.DB.prepare('SELECT COUNT(*) n, COUNT(DISTINCT br) b FROM stf_emp WHERE co=? AND act=1').bind(ctx.co).first().catch(() => null),
    ctx.env.DB.prepare('SELECT COUNT(*) n FROM v2_users WHERE co=? AND active=1').bind(ctx.co).first(),
    ctx.env.DB.prepare('SELECT COUNT(*) n, SUM(unread>0) u FROM ibx_conv WHERE co=? AND done=0').bind(ctx.co).first().catch(() => null),
  ]);
  const d0 = Date.parse(new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10) + 'T00:00:00+03:00');
  const trx = permsOf(ctx.user).includes('trx.view')
    ? await ctx.env.DB.prepare("SELECT COUNT(*) n, COALESCE(SUM(total),0) k FROM v2_transfers WHERE co=? AND at>=? AND st='done'").bind(ctx.co, d0).first().catch(() => null)
    : null;
  const rates = await kvGet(ctx.env, ctx.env.RATES_WRITE_LIVE === '1' ? liveKey(ctx.co) : v2Key(ctx.co)) || await kvGet(ctx.env, liveKey(ctx.co));
  return json({
    trxToday: trx?.n ?? null, trxKwd: trx?.k ?? 0,
    employees: emp?.n ?? 0, branches: emp?.b ?? 0, users: users.n,
    openChats: ibx?.n ?? 0, unreadChats: ibx?.u ?? 0,
    ratesAt: rates?.at || null, ratesBy: rates?.by || null,
    rates: (rates?.list || []).map((c) => ({ cur: c.cur, from: c.tiers?.[0]?.from || '' })),
  });
});

