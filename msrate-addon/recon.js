// 🔁 Finance › Reconciliation: two tables (bank statement, our books, a correspondent's statement, any report, or the Daily results)
//    are matched in the browser. Saved runs: x:rem:rc:<co> = list, x:rem:rcd:<co>:<id> = the run. Admins only, like the rest of Finance.
const P = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, v).run();
const rid = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(10)); return [...b].map((x) => a[x % a.length]).join(''); };
const DAY = /^\d{4}-\d{2}-\d{2}$/, MODES = ['bank', 'corr', 'rep', 'daily'], FLD = ['tr', 'fx', 'lcy', 'bank', 'comm', 'exv', 'vat', 'inc', 'tot'];
const side = (x) => { x = x && typeof x === 'object' ? x : {}; const head = (Array.isArray(x.head) ? x.head : []).slice(0, 40).map((h) => S(h, 60));
  return { name: S(x.name, 100), head, types: (Array.isArray(x.types) ? x.types : []).slice(0, 40).map((t) => (['num', 'date'].includes(t) ? t : 'text')),
    rows: (Array.isArray(x.rows) ? x.rows : []).slice(0, 6000).map((r) => (Array.isArray(r) ? r : []).slice(0, 40).map((c) => S(c, 200))),
    map: Object.fromEntries(Object.entries(x.map && typeof x.map === 'object' ? x.map : {}).filter(([k, v]) => /^[a-z]{1,3}$/.test(k) && Number.isInteger(v) && v >= -1 && v < 40)), bal: Number.isFinite(+x.bal) && x.bal !== '' && x.bal != null ? +x.bal : null }; };
export async function reconApi(req, env, me, url) {
  if (!me.admin) return J({ error: 'Admins only' }, 403);
  const co = me.co, lk = `x:rem:rc:${co}`;
  if (req.method === 'GET') {
    if (url.searchParams.get('daily')) {   // Daily results (Finance) as rows: date, branch, every amount
      const from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
      if (!DAY.test(from) || !DAY.test(to) || to < from) return J({ error: 'Pick a valid period' }, 400);
      if ((Date.parse(to) - Date.parse(from)) / 864e5 > 186) return J({ error: 'Pick 6 months or less' }, 400);
      const idx = P(await kvGet(env, `x:rem:idx:${co}`), []).filter((d) => d >= from && d <= to).sort(), rows = [];
      for (const d of idx) { const v = P(await kvGet(env, `x:rem:${co}:${d}`), null); if (v && Array.isArray(v.rows)) for (const r of v.rows) rows.push({ d, n: S(r.n, 80), ...Object.fromEntries(FLD.map((k) => [k, +r[k] || 0])) }); }
      return J({ days: idx.length, rows });
    }
    const id = url.searchParams.get('id');
    if (id) { const d = P(await kvGet(env, `x:rem:rcd:${co}:${S(id, 12)}`), null); return d ? J(d) : J({ error: 'Not found' }, 404); }
    return J({ list: P(await kvGet(env, lk), []) });
  }
  const b = await req.json().catch(() => ({})), L = P(await kvGet(env, lk), []);
  if (b.act === 'save') {
    const A = side(b.A), B = side(b.B); if (!A.rows.length || !B.rows.length) return J({ error: 'Both sides need rows' }, 400);
    const id = L.some((x) => x.id === b.id) ? b.id : rid(), mode = MODES.includes(b.mode) ? b.mode : 'rep';
    const opt = Object.fromEntries(Object.entries(b.opt && typeof b.opt === 'object' ? b.opt : {}).filter(([k, v]) => /^[a-z]{1,6}$/.test(k) && ['number', 'boolean', 'string'].includes(typeof v)).map(([k, v]) => [k, typeof v === 'string' ? S(v, 20) : v]));
    const ops = (Array.isArray(b.ops) ? b.ops : []).slice(0, 3000).filter((o) => Array.isArray(o) && ['m', 'u'].includes(o[0])).map((o) => [o[0], S(o[1], 20), S(o[2], 20)]);
    const sm = b.sum && typeof b.sum === 'object' ? { m: +b.sum.m || 0, a: +b.sum.a || 0, b: +b.sum.b || 0, x: +b.sum.x || 0, diff: Number.isFinite(+b.sum.diff) ? +b.sum.diff : null, from: S(b.sum.from, 12), to: S(b.sum.to, 12) } : {};
    const d = { id, name: S(b.name, 100) || 'Reconciliation', mode, opt, A, B, ops, sum: sm, at: Date.now(), by: me.name || me.u };
    const s = JSON.stringify(d); if (s.length > 1900000) return J({ error: 'Too big to save. Remove rows or columns first.' }, 400);
    await kvSet(env, `x:rem:rcd:${co}:${id}`, s);
    await kvSet(env, lk, JSON.stringify([{ id, name: d.name, mode, at: d.at, by: d.by, ...sm }, ...L.filter((x) => x.id !== id)].slice(0, 200))); return J({ ok: true, id });
  }
  if (b.act === 'del') { const id = S(b.id, 12); await env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:rem:rcd:${co}:${id}`).run(); await kvSet(env, lk, JSON.stringify(L.filter((x) => x.id !== id))); return J({ ok: true }); }
  return J({ error: 'Unknown action' }, 400);
}
