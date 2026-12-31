// 🎁 Team › Bonus: salary data per employee + bonus scenarios for management. Admins only (salaries are private).
//    x:bonus:emp:<co> = { <empId>: { sal, basic, join, civ } } + employees not in the staff list: { 'x<ID>': { x: 1, code, name, br, ... } }   x:bonus:sc:<co> = [ scenario, ... ]   x:bonus:log:<co> = last changes
const P = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, v).run();
const rid = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(8)); return [...b].map((x) => a[x % a.length]).join(''); };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const money = (v) => { const n = Math.round((+v || 0) * 1000) / 1000; return Number.isFinite(n) && n >= 0 && n < 1e7 ? n : 0; };
const award = (x) => { x = x && typeof x === 'object' ? x : {}; const t = ['m', 'amt', 'pct'].includes(x.t) ? x.t : 'm'; return { t, v: money(x.v) }; };

function scen(x, me) {
  x = x && typeof x === 'object' ? x : {};
  const ov = {}; for (const [k, v] of Object.entries(x.ov && typeof x.ov === 'object' ? x.ov : {}).slice(0, 2000)) {
    if (!/^[\w-]{1,40}$/.test(k) || !v || typeof v !== 'object') continue;
    const o = {}; if (v.el === 0 || v.el === 1) o.el = v.el; if (v.a) o.a = award(v.a); if (v.note) o.note = S(v.note, 120); if (Object.keys(o).length) ov[k] = o;
  }
  const br = {}; for (const [k, v] of Object.entries(x.br && typeof x.br === 'object' ? x.br : {}).slice(0, 100)) if (/^[\w-]{1,40}$/.test(String(k)) && v) br[k] = award(v);
  return {
    id: /^[a-z0-9]{8}$/.test(x.id) ? x.id : rid(), name: S(x.name, 80) || 'Scenario', note: S(x.note, 300),
    base: x.base === 'sal' ? 'sal' : 'basic', def: award(x.def), br,
    cut: DAY.test(x.cut) ? x.cut : '', minM: Math.max(0, Math.min(240, Math.round(+x.minM || 0))),
    plus: money(x.plus), pro: !!x.pro, rnd: [0, 1, 5, 10].includes(+x.rnd) ? +x.rnd : 0, cap: money(x.cap), ov, at: Date.now(), by: S(me.name || me.u, 60),
  };
}

export async function bonusApi(req, env, me) {
  if (!me.admin) return J({ error: 'Admins only' }, 403);
  const co = me.co, kE = `x:bonus:emp:${co}`, kS = `x:bonus:sc:${co}`;
  if (req.method === 'GET') {
    const [emps, br, data, sc] = await Promise.all([
      env.DB.prepare('SELECT id, code, name, br, job FROM stf_emp WHERE co=? AND act=1 ORDER BY ord, name').bind(co).all(),
      kvGet(env, `co:${co}:branches`), kvGet(env, kE), kvGet(env, kS)]);
    const branches = P(br, []).filter((b) => b && b.id).map((b) => ({ id: String(b.id), name: S(b.name, 80) }));
    const D = P(data, {}), xs = Object.entries(D).filter(([k, v]) => v && v.x).map(([k, v]) => ({ id: k, code: v.code || '', name: v.name || '', br: v.br || '', job: '', x: 1 }));
    return J({ emps: [...emps.results.map((e) => ({ id: e.id, code: e.code || '', name: e.name || '', br: e.br || '', job: e.job || '' })), ...xs], branches, data: D, scen: P(sc, []) });
  }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'emp') {   // salary, basic salary, joining date: one or many rows (typed in or imported from Excel)
    const D = P(await kvGet(env, kE), {}), ok = new Set((await env.DB.prepare('SELECT id FROM stf_emp WHERE co=?').bind(co).all()).results.map((r) => String(r.id)));
    let n = 0; for (const r of (Array.isArray(b.rows) ? b.rows : []).slice(0, 2000)) {
      const id = S(r && r.id, 40); if (!ok.has(id) && !(D[id] && D[id].x)) continue;
      const cur = D[id] || {}; if ('sal' in r) cur.sal = money(r.sal); if ('basic' in r) cur.basic = money(r.basic); if ('join' in r) cur.join = DAY.test(r.join) ? r.join : ''; if ('civ' in r) cur.civ = S(r.civ, 20).replace(/[^\d]/g, '');
      D[id] = cur; n++;
    }
    await kvSet(env, kE, JSON.stringify(D)); return J({ ok: true, n, data: D });
  }
  if (b.act === 'add' || b.act === 'rmx') {   // employees who are not in the staff list (new staff, vans…): only for the bonus
    const D = P(await kvGet(env, kE), {});
    if (b.act === 'rmx') { if (D[b.id] && D[b.id].x) delete D[b.id]; }
    else for (const r of (Array.isArray(b.rows) ? b.rows : []).slice(0, 500)) { const code = S(r && r.code, 20), name = S(r && r.name, 100); if (!name) continue; const id = 'x' + (code.replace(/[^\w-]/g, '') || rid()).slice(0, 30);
      D[id] = { ...(D[id] || {}), x: 1, code, name, br: S(r.br, 40), sal: money(r.sal), basic: money(r.basic), join: DAY.test(r.join) ? r.join : '', civ: S(r.civ, 20).replace(/[^\d]/g, '') }; }
    await kvSet(env, kE, JSON.stringify(D)); return J({ ok: true, data: D });
  }
  const L = P(await kvGet(env, kS), []);
  if (b.act === 'save') {
    const s = scen(b.s, me); const out = [s, ...L.filter((x) => x.id !== s.id)].slice(0, 60);
    const t = JSON.stringify(out); if (t.length > 1900000) return J({ error: 'Too many scenarios. Delete old ones first.' }, 400);
    await kvSet(env, kS, t); return J({ ok: true, s, scen: out });
  }
  if (b.act === 'del') { const out = L.filter((x) => x.id !== b.id); await kvSet(env, kS, JSON.stringify(out)); return J({ ok: true, scen: out }); }
  return J({ error: 'Unknown action' }, 400);
}
