// 🌱 five sections, each shown only to the admin and the people the admin picks (x:grow:perm:<co> → { rate:[u], chat:[u], score:[u], kb:[u], van:[u] })
//   ⭐ rate   customer ratings from a QR sticker in each branch (public /r/<tok>)      x:grow:rt:<co>:<br> ⇄ x:grow:rtk:<tok>, x:grow:rv:<co>
//   💬 chat   team chat: everyone, one room per branch, private messages             x:grow:ch:<co>:<room>, x:grow:chr:<co>:<u>
//   🏆 score  staff scorecard and employee of the month (schedule, check-in, ratings)  read only
//   📚 kb     staff handbook with "I have read it"                                     x:grow:kb:<co>, x:grow:kba:<co>:<id>
//   🚐 van    mobile van visit requests (public /van/<tok>)                            x:grow:vt:<co> ⇄ x:grow:vtk:<tok>, x:grow:van:<co>
export const P = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } };
export const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
export const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
export const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
export const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, v).run();
export const kvDel = (env, k) => env.DB.prepare('DELETE FROM kv WHERE k=?').bind(k).run();
export const rid = (n = 10) => { const a = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(n)); return [...b].map((x) => a[x % a.length]).join(''); };
export const kwDay = (ms = Date.now()) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
export const FEATS = ['rate', 'chat', 'score', 'kb', 'van', 'queue', 'req', 'insp', 'ideas', 'oc'];
const PAGE = { rate: 'ratings', chat: 'chat', score: 'score', kb: 'kb', van: 'van', queue: 'queue', req: 'requests', insp: 'visits', ideas: 'ideas', oc: 'openclose' };
const TSPACE = ['chat', 'score', 'kb', 'requests', 'visits', 'ideas', 'openclose'];
import { grow2Api, grow2Public, quizBonus } from './grow2.js';
import { grow3Api, grow3Public } from './grow3.js';

export async function perm(env, co) { const p = P(await kvGet(env, `x:grow:perm:${co}`), {}); const o = {}; for (const f of FEATS) o[f] = Array.isArray(p[f]) ? p[f] : []; return o; }
const inP = (L, u) => L.includes('*') || L.includes(u);   // '*' = every staff user, also ones added later
export async function canGrow(env, me, f) { if (me.admin) return true; return inP((await perm(env, me.co))[f], me.u); }
export async function growPages(env, co, me) { if (me.role === 'admin') return Object.values(PAGE); const p = await perm(env, co), L = FEATS.filter((f) => inP(p[f], me.u)).map((f) => PAGE[f]);
  if (L.some((x) => TSPACE.includes(x)) && !L.includes('chat')) L.push('chat');   // the menu has one item for the team space tabs
  return L; }
export async function growHas(env, co, me, page) { if (me.role === 'admin') return true; const p = await perm(env, co), f = growFeat(page); return !!f && inP(p[f], me.u); }
export const growFeat = (page) => Object.keys(PAGE).find((f) => PAGE[f] === page);
export async function users(env, co) { return P(await kvGet(env, `co:${co}:users`), []).filter((u) => u && u.u && u.active !== false).map((u) => ({ u: u.u, name: u.name || u.u, admin: u.role === 'admin' })); }
export async function branches(env, co) { return P(await kvGet(env, `co:${co}:branches`), []).filter((b) => b && b.id).map((b) => ({ id: String(b.id), name: b.name || b.id })); }
export async function coName(env, co) { const b = P(await kvGet(env, `co:${co}:brand`), {}) || {}; return S(b.name, 60) || 'KIECO Exchange'; }

// ---------- 🌐 public: rating form and van request ----------
export async function limited(env, req, key, max) { const ip = req.headers.get('CF-Connecting-IP') || 'x', h = new Date().toISOString().slice(0, 13), k = `x:rl:g:${key}:${ip}:${h}`; const n = +((await kvGet(env, k)) || 0); if (n >= max) return true; await kvSet(env, k, String(n + 1)); return false; }
export async function growPublic(req, env, kind, tok, note, push) {
  if (kind === 'qt' || kind === 'qs' || kind === 'qk') return grow2Public(req, env, kind, tok, note, push);
  if (kind === 'bp') return grow3Public(req, env, kind, tok, note, push);
  if (kind === 'rate') {
    const L = P(await kvGet(env, `x:grow:rtk:${tok}`), null); if (!L) return J({ error: 'This link is not working any more' }, 404);
    const br = (await branches(env, L.co)).find((b) => b.id === L.br);
    if (req.method === 'GET') { const { results } = await env.DB.prepare('SELECT id, name FROM stf_emp WHERE co=? AND br=? AND act=1 ORDER BY ord, name').bind(L.co, L.br).all().catch(() => ({ results: [] }));
      return J({ co: await coName(env, L.co), br: br ? br.name : '', emps: (results || []).map((e) => ({ id: e.id, name: String(e.name || '').split(/\s+/).slice(0, 2).join(' ') })) }); }
    if (await limited(env, req, 'rate', 6)) return J({ error: 'Thank you — you already sent a rating' }, 429);
    const b = await req.json().catch(() => ({})), s = Math.round(+b.s); if (!(s >= 1 && s <= 5)) return J({ error: 'Choose the stars' }, 400);
    const r = { id: rid(), at: Date.now(), br: L.br, e: S(b.e, 20), s, c: S(b.c, 400), ph: S(b.ph, 20).replace(/[^\d+]/g, ''), tags: (Array.isArray(b.tags) ? b.tags : []).map((x) => S(x, 30)).slice(0, 5) };
    const k = `x:grow:rv:${L.co}`, A = P(await kvGet(env, k), []); A.unshift(r); await kvSet(env, k, JSON.stringify(A.slice(0, 3000)));
    if (s <= 2) { try { await note(env, L.co, { t: `⭐ ${s}/5 rating · ${br ? br.name : ''}`, b: r.c || 'No comment', k: 'rate', href: 'ratings.html' }); } catch (e) {} try { await push(env, L.co, 'high'); } catch (e) {} }
    return J({ ok: true });
  }
  if (kind === 'van') {
    const co = await kvGet(env, `x:grow:vtk:${tok}`); if (!co) return J({ error: 'This link is not working any more' }, 404);
    if (req.method === 'GET') return J({ co: await coName(env, co) });
    if (await limited(env, req, 'van', 4)) return J({ error: 'Your request was received. We will call you.' }, 429);
    const b = await req.json().catch(() => ({})), ph = S(b.ph, 20).replace(/[^\d+]/g, '');
    if (S(b.name, 80).length < 2 || ph.length < 8 || S(b.addr, 200).length < 3) return J({ error: 'Write your name, phone and address' }, 400);
    const v = { id: rid(), at: Date.now(), name: S(b.name, 80), comp: S(b.comp, 100), ph, addr: S(b.addr, 200), map: /^https:\/\//.test(S(b.map, 300)) ? S(b.map, 300) : '', d: /^\d{4}-\d{2}-\d{2}$/.test(b.d) ? b.d : '', tm: S(b.tm, 20), amt: Math.max(0, +b.amt || 0), cur: S(b.cur, 20), people: Math.max(0, Math.min(999, +b.people || 0)), note: S(b.note, 400), st: 'new' };
    const k = `x:grow:van:${co}`, A = P(await kvGet(env, k), []); A.unshift(v); await kvSet(env, k, JSON.stringify(A.slice(0, 800)));
    try { await note(env, co, { t: `🚐 New van visit request · ${v.name}`, b: `${v.comp ? v.comp + ' · ' : ''}${v.addr}`, k: 'van', href: 'van.html' }); } catch (e) {} try { await push(env, co, 'high'); } catch (e) {}
    return J({ ok: true });
  }
  return J({ error: 'Not found' }, 404);
}

// ---------- 🏆 scorecard ----------
async function scoreOf(env, co, m) {
  const d0 = `${m}-01`, d1 = `${m}-32`;
  const [{ results: E }, { results: SH }, { results: AT }] = await Promise.all([
    env.DB.prepare('SELECT id, name, br, job FROM stf_emp WHERE co=? AND act=1').bind(co).all().catch(() => ({ results: [] })),
    env.DB.prepare('SELECT d, e, s FROM stf_sched WHERE co=? AND d>=? AND d<? AND off=0 AND s IS NOT NULL AND s<>\'\'').bind(co, d0, d1).all().catch(() => ({ results: [] })),
    env.DB.prepare('SELECT k, v FROM kv WHERE k>=? AND k<?').bind(`x:att:${co}:${d0}:`, `x:att:${co}:${d1}`).all().catch(() => ({ results: [] }))]);
  const att = {}; for (const r of AT || []) { const p = r.k.split(':'); att[p[3] + '|' + p[4]] = P(r.v, {}); }
  const today = kwDay(), brs = await branches(env, co), brN = (id) => (brs.find((b) => b.id === id) || {}).name || id || '';
  const rv = P(await kvGet(env, `x:grow:rv:${co}`), []).filter((r) => kwDay(r.at).slice(0, 7) === m);
  const useAtt = (AT || []).length > 0, R = {};
  for (const e of E || []) R[e.id] = { id: e.id, name: e.name, br: brN(e.br), job: e.job || '', days: 0, came: 0, late: 0, absent: 0, rN: 0, rS: 0 };
  for (const s of SH || []) { const x = R[s.e]; if (!x || s.d > today) continue; x.days++;
    const a = att[s.d + '|' + s.e]; if (a && a.in) { x.came++; const mm = /^(\d{1,2}):(\d{2})/.exec(s.s || ''); if (mm) { const start = Date.parse(s.d + 'T00:00:00Z') - 3 * 3600e3 + (+mm[1] * 60 + +mm[2]) * 60e3; if (a.in > start + 10 * 60e3) x.late++; } } else if (s.d < today) x.absent++; }
  for (const r of rv) { const x = R[r.e]; if (x) { x.rN++; x.rS += r.s; } }
  const L = Object.values(R).filter((x) => x.days > 0 || x.rN > 0).map((x) => {
    const attP = x.days ? x.came / x.days : 1, onP = x.came ? 1 - x.late / x.came : 1, rate = x.rN ? x.rS / x.rN : 0;
    // points out of 100: coming 50, on time 30, customer rating 20 (when there is no check-in yet, ratings and shifts count)
    let pts = useAtt ? attP * 50 + onP * 30 + (x.rN ? (rate / 5) * 20 : 14) : (x.rN ? (rate / 5) * 70 : 49) + Math.min(30, x.days * 1.2);
    return { ...x, rate: Math.round(rate * 10) / 10, attP: Math.round(attP * 100), onP: Math.round(onP * 100), pts: Math.round(pts) };
  }).sort((a, b) => b.pts - a.pts || b.rN - a.rN || b.days - a.days);
  try { await quizBonus(env, co, L); L.sort((a, b2) => b2.pts - a.pts || b2.rN - a.rN || b2.days - a.days); } catch (e) {}
  const best = L.find((x) => x.days >= 8) || L[0] || null;
  return { m, useAtt, list: L, best };
}

// ---------- signed in ----------
export async function growApi(req, env, me, note, push) {
  const url = new URL(req.url), co = me.co, v = url.searchParams.get('v') || '';
  const b = req.method === 'POST' ? await req.json().catch(() => ({})) : {}, act = b.act || '';
  const need = async (f) => { if (!(await canGrow(env, me, f))) throw Object.assign(new Error('You do not have this page. Ask the admin.'), { st: 403 }); };
  try {
    if (/^(bpage|oc)$/.test(v) || /^(bp|oc)[A-Z]/.test(act)) return await grow3Api(req, env, me, note, push, url, b);
    if (/^(queue|req|insp|ideas)/.test(v) || /^(q[A-Z]|req|insp|idea|kbQuiz)/.test(act)) return await grow2Api(req, env, me, note, push, url, b);
    // 🔐 who can see each section (admin only)
    if (v === 'perm' || act === 'perm') {
      if (!me.admin) return J({ error: 'Admins only' }, 403);
      const p = await perm(env, co);
      if (act === 'perm') { const f = b.f; if (!FEATS.includes(f)) return J({ error: 'Bad section' }, 400); const U = new Set((await users(env, co)).map((u) => u.u)); p[f] = b.all === true ? ['*'] : [...new Set((Array.isArray(b.users) ? b.users : []).filter((u) => U.has(u)))]; await kvSet(env, `x:grow:perm:${co}`, JSON.stringify(p)); }
      return J({ perm: p, users: (await users(env, co)).filter((u) => !u.admin) });
    }
    // ⭐ ratings
    if (v === 'rate' || /^rate/.test(act)) {
      await need('rate'); const brs = await branches(env, co);
      if (act === 'rateLink') { if (!me.admin) return J({ error: 'Admins only' }, 403); const br = brs.find((x) => x.id === S(b.br, 40)); if (!br) return J({ error: 'Branch not found' }, 400);
        const old = await kvGet(env, `x:grow:rt:${co}:${br.id}`); if (old && b.renew) await kvDel(env, `x:grow:rtk:${old}`);
        if (!old || b.renew) { const t = rid(16); await kvSet(env, `x:grow:rtk:${t}`, JSON.stringify({ co, br: br.id })); await kvSet(env, `x:grow:rt:${co}:${br.id}`, t); } }
      if (act === 'rateSeen') { const k = `x:grow:rv:${co}`, A = P(await kvGet(env, k), []); const x = A.find((r) => r.id === b.id); if (x) { x.done = !!b.done; x.doneBy = me.name; await kvSet(env, k, JSON.stringify(A)); } }
      const days = Math.max(1, Math.min(365, +url.searchParams.get('days') || 30)), from = Date.now() - days * 864e5;
      const A = P(await kvGet(env, `x:grow:rv:${co}`), []).filter((r) => r.at >= from);
      const { results: E } = await env.DB.prepare('SELECT id, name, br FROM stf_emp WHERE co=?').bind(co).all().catch(() => ({ results: [] }));
      const eN = {}; for (const e of E || []) eN[e.id] = e.name;
      const toks = {}; for (const br of brs) toks[br.id] = await kvGet(env, `x:grow:rt:${co}:${br.id}`);
      const by = (key) => { const o = {}; for (const r of A) { const kk = key(r); if (!kk) continue; const x = (o[kk] = o[kk] || { n: 0, s: 0, low: 0 }); x.n++; x.s += r.s; if (r.s <= 2) x.low++; } return o; };
      const bb = by((r) => r.br), be = by((r) => r.e);
      return J({ days, admin: me.admin, n: A.length, avg: A.length ? Math.round((A.reduce((a, r) => a + r.s, 0) / A.length) * 10) / 10 : 0, stars: [1, 2, 3, 4, 5].map((s) => A.filter((r) => r.s === s).length),
        branches: brs.map((br) => ({ ...br, tok: toks[br.id] || '', n: (bb[br.id] || {}).n || 0, avg: bb[br.id] ? Math.round((bb[br.id].s / bb[br.id].n) * 10) / 10 : 0, low: (bb[br.id] || {}).low || 0 })),
        emps: Object.entries(be).map(([e, x]) => ({ e, name: eN[e] || e, n: x.n, avg: Math.round((x.s / x.n) * 10) / 10 })).sort((a, b2) => b2.avg - a.avg || b2.n - a.n),
        list: A.slice(0, 200).map((r) => ({ ...r, brN: (brs.find((x) => x.id === r.br) || {}).name || r.br, eN: eN[r.e] || r.by || '' })) });
    }
    // 💬 team chat
    if (v === 'chat' || act === 'say' || act === 'chatDel') {
      await need('chat'); const p = await perm(env, co), U = (await users(env, co)).filter((u) => u.admin || inP(p.chat, u.u)), brs = await branches(env, co);
      const okRoom = (r) => r === 'all' || (r.startsWith('br:') && brs.some((x) => 'br:' + x.id === r)) || (r.startsWith('dm:') && r.slice(3).split('|').includes(me.u) && r.slice(3).split('|').every((u) => U.some((x) => x.u === u)));
      const room = S(b.room || url.searchParams.get('room') || 'all', 80); if (!okRoom(room)) return J({ error: 'Room not found' }, 400);
      const k = `x:grow:ch:${co}:${room}`;
      if (act === 'say') { const t = S(b.t, 1000); if (!t) return J({ error: 'Write a message' }, 400); const A = P(await kvGet(env, k), []); A.push({ id: rid(), at: Date.now(), u: me.u, n: me.name, t }); await kvSet(env, k, JSON.stringify(A.slice(-400))); }
      if (act === 'chatDel') { const A = P(await kvGet(env, k), []), i = A.findIndex((x) => x.id === b.id && (x.u === me.u || me.admin)); if (i >= 0) { A[i].t = ''; A[i].del = 1; await kvSet(env, k, JSON.stringify(A)); } }
      const rooms = ['all', ...brs.map((x) => 'br:' + x.id), ...U.filter((u) => u.u !== me.u).map((u) => 'dm:' + [me.u, u.u].sort().join('|'))];
      const { results: LR } = await env.DB.prepare('SELECT k, v FROM kv WHERE k>=? AND k<?').bind(`x:grow:ch:${co}:`, `x:grow:ch:${co}:\uffff`).all();
      const last = {}; for (const r of LR || []) { const A = P(r.v, []); last[r.k.slice(`x:grow:ch:${co}:`.length)] = A; }
      const rk = `x:grow:chr:${co}:${me.u}`, RD = P(await kvGet(env, rk), {}); RD[room] = Date.now(); await kvSet(env, rk, JSON.stringify(RD));
      const after = +url.searchParams.get('after') || 0, msgs = (last[room] || []).filter((x) => x.at > after).slice(-200);
      return J({ me: me.u, room, msgs, users: U.map((u) => ({ u: u.u, name: u.name })), rooms: rooms.map((r) => { const A = last[r] || [], lm = A[A.length - 1];
        return { id: r, name: r === 'all' ? 'all' : r.startsWith('br:') ? (brs.find((x) => 'br:' + x.id === r) || {}).name : (U.find((u) => u.u === r.slice(3).split('|').find((x) => x !== me.u)) || {}).name, kind: r === 'all' ? 'all' : r.slice(0, 2), unread: A.filter((x) => x.at > (RD[r] || 0) && x.u !== me.u).length, last: lm ? { at: lm.at, n: lm.n, t: lm.del ? '' : lm.t.slice(0, 60) } : null }; }) });
    }
    // 🏆 scorecard
    if (v === 'score') { await need('score'); const m = /^\d{4}-\d{2}$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : kwDay().slice(0, 7); return J(await scoreOf(env, co, m)); }
    // 📚 handbook
    if (v === 'kb' || /^kb/.test(act)) {
      await need('kb'); const k = `x:grow:kb:${co}`; let A = P(await kvGet(env, k), []);
      if (/^kb(Save|Del)$/.test(act) && !me.admin) return J({ error: 'Only the admin can write in the handbook' }, 403);
      if (act === 'kbSave') { const t = S(b.t, 140), body = S(b.body, 12000); if (!t || !body) return J({ error: 'Write the title and the text' }, 400);
        let x = A.find((a) => a.id === b.id); if (!x) { x = { id: rid(8), ver: 0 }; A.unshift(x); }
        const quiz = (Array.isArray(b.quiz) ? b.quiz : []).slice(0, 10).map((q) => ({ q: S(q.q, 200), a: (Array.isArray(q.a) ? q.a : []).map((o) => S(o, 120)).filter(Boolean).slice(0, 5), c: Math.max(0, +q.c || 0) })).filter((q) => q.q && q.a.length >= 2 && q.c < q.a.length);
        Object.assign(x, { t, body, cat: S(b.cat, 40) || 'General', must: !!b.must, quiz, ver: (x.ver || 0) + 1, at: Date.now(), by: me.name }); await kvSet(env, k, JSON.stringify(A.slice(0, 400))); }
      if (act === 'kbDel') { A = A.filter((a) => a.id !== b.id); await kvSet(env, k, JSON.stringify(A)); await kvDel(env, `x:grow:kba:${co}:${b.id}`); }
      if (act === 'kbRead') { const x = A.find((a) => a.id === b.id); if (x) { const ak = `x:grow:kba:${co}:${x.id}`, R = P(await kvGet(env, ak), {}); R[me.u] = { v: x.ver, at: Date.now(), n: me.name }; await kvSet(env, ak, JSON.stringify(R)); } }
      const q = S(url.searchParams.get('q'), 60).toLowerCase();
      const { results: AK } = await env.DB.prepare('SELECT k, v FROM kv WHERE k>=? AND k<?').bind(`x:grow:kba:${co}:`, `x:grow:kba:${co}:\uffff`).all();
      const acks = {}; for (const r of AK || []) acks[r.k.split(':').pop()] = P(r.v, {});
      const p = await perm(env, co), readers = (await users(env, co)).filter((u) => !u.admin && inP(p.kb, u.u));
      const { results: QR } = await env.DB.prepare('SELECT k, v FROM kv WHERE k>=? AND k<?').bind(`x:grow:kbq:${co}:`, `x:grow:kbq:${co}:\uffff`).all(); const qz = {}; for (const r of QR || []) qz[r.k.split(':').pop()] = P(r.v, {});
      return J({ admin: me.admin, list: A.filter((a) => !q || (a.t + ' ' + a.body + ' ' + a.cat).toLowerCase().includes(q)).map((a) => { const R = acks[a.id] || {}, mine = R[me.u];
        const QZ = qz[a.id] || {}, myQ = QZ[me.u];
        return { ...a, quiz: me.admin ? a.quiz : (a.quiz || []).map((q) => ({ q: q.q, a: q.a })), myQuiz: myQ && myQ.v >= a.ver ? myQ : null, read: !!(mine && mine.v >= a.ver), readers: me.admin ? readers.map((u) => ({ name: u.name, ok: !!(R[u.u] && R[u.u].v >= a.ver), quiz: QZ[u.u] && QZ[u.u].v >= a.ver ? QZ[u.u].score : null })) : undefined }; }) });
    }
    // 🚐 van visits
    if (v === 'van' || /^van/.test(act)) {
      await need('van'); const k = `x:grow:van:${co}`; let A = P(await kvGet(env, k), []);
      if (act === 'vanLink') { if (!me.admin) return J({ error: 'Admins only' }, 403); const old = await kvGet(env, `x:grow:vt:${co}`); if (old && b.renew) await kvDel(env, `x:grow:vtk:${old}`);
        if (!old || b.renew) { const t = rid(16); await kvSet(env, `x:grow:vtk:${t}`, co); await kvSet(env, `x:grow:vt:${co}`, t); } }
      if (act === 'vanSet') { const x = A.find((a) => a.id === b.id); if (!x) return J({ error: 'Not found' }, 404);
        if (!['new', 'ok', 'no', 'done'].includes(b.st)) return J({ error: 'Bad status' }, 400);
        x.st = b.st; x.by = me.name; x.upd = Date.now(); if (b.st === 'ok') { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.sd || '')) return J({ error: 'Choose the visit date' }, 400); x.sd = b.sd; x.stm = S(b.stm, 20); x.team = S(b.team, 100); }
        if (b.st === 'no') x.why = S(b.why, 200); await kvSet(env, k, JSON.stringify(A)); }
      return J({ admin: me.admin, tok: await kvGet(env, `x:grow:vt:${co}`), list: A });
    }
    if (v === 'search') {   // handbook hits for Ctrl+K
      if (!(await canGrow(env, me, 'kb'))) return J({ hits: [] }); const q = S(url.searchParams.get('q'), 40).toLowerCase(); if (q.length < 2) return J({ hits: [] });
      return J({ hits: P(await kvGet(env, `x:grow:kb:${co}`), []).filter((a) => (a.t + ' ' + a.body).toLowerCase().includes(q)).slice(0, 6).map((a) => ({ k: 'kb', t: a.t, s: a.cat, href: 'kb.html?id=' + a.id })) });
    }
    if (v === 'badge') {   // unread chat and must-read handbook pages for the menu
      const o = {};
      if (await canGrow(env, me, 'chat')) { const RD = P(await kvGet(env, `x:grow:chr:${co}:${me.u}`), {}); const { results } = await env.DB.prepare('SELECT k, v FROM kv WHERE k>=? AND k<?').bind(`x:grow:ch:${co}:`, `x:grow:ch:${co}:\uffff`).all(); let n = 0;
        for (const r of results || []) { const room = r.k.slice(`x:grow:ch:${co}:`.length); if (room.startsWith('dm:') && !room.slice(3).split('|').includes(me.u)) continue; n += P(r.v, []).filter((x) => x.at > (RD[room] || 0) && x.u !== me.u).length; } o.chat = n; }
      if (!me.admin && (await canGrow(env, me, 'kb'))) { const A = P(await kvGet(env, `x:grow:kb:${co}`), []).filter((a) => a.must); let n = 0; for (const a of A) { const R = P(await kvGet(env, `x:grow:kba:${co}:${a.id}`), {}); if (!(R[me.u] && R[me.u].v >= a.ver)) n++; } o.kb = n; }
      if (me.admin) { o.req = P(await kvGet(env, `x:grow:rq:${co}`), []).filter((a) => a.st === 'new').length; o.ideas = P(await kvGet(env, `x:grow:id:${co}`), []).filter((a) => a.st === 'new').length; o.van = P(await kvGet(env, `x:grow:van:${co}`), []).filter((a) => a.st === 'new').length; o.rate = P(await kvGet(env, `x:grow:rv:${co}`), []).filter((r) => r.s <= 2 && !r.done && r.at > Date.now() - 7 * 864e5).length; }
      o.tspace = (o.chat || 0) + (o.kb || 0) + (o.req || 0) + (o.ideas || 0);   // one number on the Team space menu item
      return J(o);
    }
    return J({ error: 'Unknown' }, 400);
  } catch (e) { return J({ error: e.message || 'Error' }, e.st || 500); }
}
