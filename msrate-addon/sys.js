// 🧭 System-wide tools (asked 27 Dec): one search for the whole system, an alerts list (🔔), an activity log for the admin,
// sign-out after the device is left alone (off until the admin sets minutes), favourite pages per user, and an offline guard (browser only).
// kv x:sys:idle:<co>        = minutes (0 = off)
// kv x:fav:<co>:<u>         = ["page.html", ...] up to 6
// kv x:nt:<co>              = [{ id, at, t, b, k, href }] newest first, last 200   (copied from the alerts the phone already gets)
// kv x:nt:seen              = { "<source key>": "<last id>" }
// kv x:ntr:<co>:<u>         = ISO time of the last alert this user has read
// D1 sys_act (co, at, by, path, act, info)   who changed what (writes only; ids, never values)
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const P = (s, d) => { try { return JSON.parse(s) ?? d; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

let made = false;
async function table(env) {
  if (made) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS sys_act (co TEXT NOT NULL, at INTEGER, "by" TEXT, path TEXT, act TEXT, info TEXT)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS sys_act_at ON sys_act (co, at)').run(); made = true;
}

// ---------- 📝 activity log: called after every write that went through ----------
const SKIP = /^\/api\/(tick|changes|login|logout|me|push|beacon|corprating|x\/(sys|menubadge|crate|creg|cc2\/beat|ccx\/beat)|inbox\/(seen|typing|read|poll|beat))/;
const KEEP = ['act', 'c', 'cid', 'id', 'qid', 'e', 'd', 'k', 'br', 'st', 'side', 'page', 'kind', 'type'];
export async function sysLog(env, me, req, body, status) {
  try {
    const url = new URL(req.url), path = url.pathname.toLowerCase();
    if (!me || status >= 400 || !path.startsWith('/api/') || SKIP.test(path)) return;
    await table(env);
    let b = {}; try { b = body ? JSON.parse(body) : {}; } catch (e) {}
    const info = {}; if (b && typeof b === 'object' && !Array.isArray(b)) for (const k of KEEP) if (b[k] != null && typeof b[k] !== 'object') info[k] = S(b[k], 40);
    const act = S(info.act || req.method, 30); delete info.act;
    const by = S(me.name || me.u, 60), now = Date.now();
    // the same change again within 20 s (autosave) counts once
    const last = await env.DB.prepare('SELECT at FROM sys_act WHERE co=? AND "by"=? AND path=? AND act=? ORDER BY at DESC LIMIT 1').bind(me.co, by, path, act).first();
    if (last && now - last.at < 20e3) return;
    await env.DB.prepare('INSERT INTO sys_act (co, at, "by", path, act, info) VALUES (?, ?, ?, ?, ?, ?)').bind(me.co, now, by, path, act, Object.keys(info).length ? JSON.stringify(info) : null).run();
    if (Math.random() < 0.01) await env.DB.prepare('DELETE FROM sys_act WHERE at < ?').bind(now - 400 * 864e5).run();
  } catch (e) {}
}

// ---------- 🔔 copy every new alert the admin phones get into one list ----------
const SRC = [['x:corp:alert:', 'corp', 'corpdesk.html'], ['x:cc:callalert:', 'care', 'ccdesk.html'], ['x:health:', 'health', 'health.html'], ['x:desk:am:', 'desk', 'dash.html']];
export async function sysTick(env) {
  const now = Date.now(), lt = +(await kvGet(env, 'x:nt:tick')) || 0; if (now - lt < 55e3) return; await kvPut(env, 'x:nt:tick', String(now));
  const seen = P(await kvGet(env, 'x:nt:seen'), {}); let dirty = false; const add = {};
  for (const [pre, k, href] of SRC) {
    const { results } = await env.DB.prepare('SELECT k, v FROM kv WHERE k LIKE ?').bind(pre + '%').all();
    for (const row of results || []) { const co = row.k.slice(pre.length); if (!/^\d{1,12}$/.test(co)) continue;
      const v = P(row.v, {}), L = k === 'desk' ? (v.t ? { id: 'am' + v.d, at: v.at, t: v.t, b: v.b } : null) : v.last;
      if (!L || !L.id || !L.t || seen[row.k] === L.id) continue;
      seen[row.k] = L.id; dirty = true; if (now - Date.parse(L.at || 0) > 864e5) continue;
      (add[co] = add[co] || []).push({ id: k + ':' + L.id, at: L.at || new Date(now).toISOString(), t: S(L.t, 120), b: S(L.b, 600), k, href }); }
  }
  for (const [co, A] of Object.entries(add)) { const key = `x:nt:${co}`, old = P(await kvGet(env, key), []), ids = new Set(old.map((x) => x.id));
    await kvPut(env, key, [...A.filter((x) => !ids.has(x.id)).sort((a, b) => (a.at < b.at ? 1 : -1)), ...old].slice(0, 200)); }
  if (dirty) await kvPut(env, 'x:nt:seen', seen);
}

// ---------- the API ----------
const may = (me, p) => me.admin || (me.pages || []).includes(p);
export async function sysApi(req, env, me, url, corpSee) {
  const co = me.co, sub = url.pathname.toLowerCase().replace(/^\/api\/x\/sys\/?/, '');
  const fk = `x:fav:${co}:${me.u}`;
  if (sub === 'cfg' && req.method === 'GET') {
    let unread = 0; if (me.admin) { const L = P(await kvGet(env, `x:nt:${co}`), []), r = (await kvGet(env, `x:ntr:${co}:${me.u}`)) || ''; unread = L.filter((x) => x.at > r).length; }
    return J({ idle: +(await kvGet(env, `x:sys:idle:${co}`)) || 0, fav: P(await kvGet(env, fk), []), admin: !!me.admin, unread });
  }
  const b = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  if (sub === 'fav' && req.method === 'POST') { const L = [...new Set((Array.isArray(b.fav) ? b.fav : []).map((x) => S(x, 60)).filter((x) => /^[a-z0-9_-]+\.html$/i.test(x)))].slice(0, 6); await kvPut(env, fk, L); return J({ ok: true, fav: L }); }
  if (sub === 'idle' && req.method === 'POST') { if (!me.admin) return J({ error: 'Admins only' }, 403); const m = Math.max(0, Math.min(480, Math.round(+b.min || 0))); await kvPut(env, `x:sys:idle:${co}`, String(m)); return J({ ok: true, idle: m }); }
  if (sub === 'notes') {
    if (!me.admin) return J({ error: 'Admins only' }, 403);
    const rk = `x:ntr:${co}:${me.u}`;
    if (req.method === 'POST') { await kvPut(env, rk, new Date().toISOString()); return J({ ok: true }); }
    return J({ read: (await kvGet(env, rk)) || '', list: P(await kvGet(env, `x:nt:${co}`), []).slice(0, 60) });
  }
  if (sub === 'search') {
    const q = S(url.searchParams.get('q'), 40).toLowerCase(); if (q.length < 2) return J({ hits: [] });
    const hits = [], has = (s) => String(s || '').toLowerCase().includes(q);
    if (corpSee) {
      for (const x of P(await kvGet(env, `x:corp:regs:${co}`), [])) if (has(x.name) || has(x.cr) || has(x.id)) hits.push({ k: 'company', t: x.name || x.id, s: x.st || '', href: `corpreg.html?id=${encodeURIComponent(x.id)}` });
      const qn = q.replace(/^#/, '');
      for (const x of P(await kvGet(env, `x:corp:q:${co}`), [])) if (String(x.g || x.id).toLowerCase() === qn || String(x.id).toLowerCase() === qn) hits.push({ k: 'quote', t: `${String(x.g || x.id).toUpperCase()} · ${x.company || ''}`, s: `${x.c} ${(+x.amt || 0).toLocaleString('en-US')} · ${x.st}`, href: 'corpposts.html' });
    }
    if (me.admin || (me.perms || []).includes('hr') || may(me, 'staffinfo') || may(me, 'team')) {
      const { results } = await env.DB.prepare('SELECT name, code, br, job FROM stf_emp WHERE co=? AND act=1 AND (lower(name) LIKE ? OR code = ?) LIMIT 12').bind(co, '%' + q + '%', q).all().catch(() => ({ results: [] }));
      for (const e of results || []) hits.push({ k: 'staff', t: e.name, s: [e.code, e.job].filter(Boolean).join(' · '), href: `staffinfo.html?q=${encodeURIComponent(e.name)}` });
    }
    return J({ hits: hits.slice(0, 30) });
  }
  if (sub === 'log') {
    if (!me.admin) return J({ error: 'Admins only' }, 403); await table(env);
    const day = (s, end) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - 3 * 3600e3 + (end ? 864e5 : 0) : null; };
    const lo = day(url.searchParams.get('from')) ?? Date.now() - 7 * 864e5, hi = day(url.searchParams.get('to'), true) ?? Date.now() + 60e3, by = S(url.searchParams.get('by'), 60);
    const { results } = await env.DB.prepare(`SELECT at, "by", path, act, info FROM sys_act WHERE co=? AND at>=? AND at<? ${by ? 'AND "by"=?' : ''} ORDER BY at DESC LIMIT 1000`).bind(...[co, lo, hi, ...(by ? [by] : [])]).all();
    const ppl = await env.DB.prepare('SELECT DISTINCT "by" FROM sys_act WHERE co=? AND at>=? ORDER BY "by"').bind(co, Date.now() - 90 * 864e5).all();
    return J({ rows: results || [], people: (ppl.results || []).map((x) => x.by) });
  }
  return J({ error: 'Not found' }, 404);
}
