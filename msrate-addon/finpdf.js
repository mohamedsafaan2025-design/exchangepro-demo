// 📄 Finance › PDF to Excel: the page reads the PDF in the browser (pdf.js), the admin fixes the table, and it can be saved here
//    (x:rem:pdf:<co> = list, x:rem:pdfd:<co>:<id> = the table) and sent for a short AI note. Admins only, like the rest of Finance.
import { TEXT, aiRun, aiQuota } from './remit.js';
const P = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, v).run();
const rid = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(10)); return [...b].map((x) => a[x % a.length]).join(''); };
const KINDS = ['bank', 'fin', 'branch', 'any'];
export async function finpdfApi(req, env, me, url) {
  if (!me.admin) return J({ error: 'Admins only' }, 403);
  const co = me.co, lk = `x:rem:pdf:${co}`;
  if (req.method === 'GET') { const id = url.searchParams.get('id');
    if (id) { const d = P(await kvGet(env, `x:rem:pdfd:${co}:${S(id, 12)}`), null); return d ? J(d) : J({ error: 'Not found' }, 404); }
    return J({ list: P(await kvGet(env, lk), []) }); }
  const b = await req.json().catch(() => ({})), L = P(await kvGet(env, lk), []);
  if (b.act === 'save') {
    const head = (Array.isArray(b.head) ? b.head : []).slice(0, 40).map((x) => S(x, 60)), types = (Array.isArray(b.types) ? b.types : []).slice(0, 40).map((x) => (['num', 'date'].includes(x) ? x : 'text'));
    const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 6000).map((r) => (Array.isArray(r) ? r : []).slice(0, 40).map((x) => S(x, 200)));
    if (!head.length || !rows.length) return J({ error: 'Nothing to save' }, 400);
    const id = L.some((x) => x.id === b.id) ? b.id : rid(), d = { id, name: S(b.name, 100) || 'PDF', kind: KINDS.includes(b.kind) ? b.kind : 'any', head, types, rows, at: Date.now(), by: me.name || me.u };
    const s = JSON.stringify(d); if (s.length > 950000) return J({ error: 'Too big to save. Remove rows or columns first.' }, 400);
    await kvSet(env, `x:rem:pdfd:${co}:${id}`, s);
    const meta = { id, name: d.name, kind: d.kind, at: d.at, by: d.by, rows: rows.length, cols: head.length };
    await kvSet(env, lk, JSON.stringify([meta, ...L.filter((x) => x.id !== id)].slice(0, 200))); return J({ ok: true, id }); }
  if (b.act === 'del') { const id = S(b.id, 12); await env.DB.prepare('DELETE FROM kv WHERE k=?').bind(`x:rem:pdfd:${co}:${id}`).run(); await kvSet(env, lk, JSON.stringify(L.filter((x) => x.id !== id))); return J({ ok: true }); }
  if (b.act === 'ai') {
    if (!(await aiQuota(env, co))) return J({ error: 'Daily AI limit reached. Try tomorrow.' }, 429);
    const ar = b.lang === 'ar', kind = { bank: 'a bank statement', fin: 'financial statements', branch: 'a branch / currency report of a money exchange company', any: 'a table' }[b.kind] || 'a table';
    const sys = `You are a financial analyst for a money exchange company in Kuwait (amounts in KWD unless the data says otherwise). You get a summary of ${kind} that was converted from PDF. Write ${ar ? 'in simple Gulf Arabic' : 'in simple English'}: 4 to 7 short bullet points — the main numbers, what changed, risks or anything unusual, and 2 practical actions. Use only the numbers given; never invent figures. No preamble.`;
    try { const r = await aiRun(env, TEXT, { messages: [{ role: 'system', content: sys }, { role: 'user', content: S(b.summary, 7000) }], max_tokens: 900, temperature: 0.2 }); return J({ text: r.text }); }
    catch (e) { return J({ error: String(e.message || e).slice(0, 300) }, 502); } }
  return J({ error: 'Unknown' }, 400);
}
