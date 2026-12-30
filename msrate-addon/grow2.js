// 🎫 queue tickets · 🛠 branch requests · 📋 branch visits · 📝 handbook quiz · 💡 staff ideas  (same "who can see" list as grow.js)
//   queue   x:grow:qt:<co>:<br> ⇄ x:grow:qtk:<tok> (customer QR, /t/<tok>), x:grow:qs:<co>:<br> ⇄ x:grow:qsk:<tok> (branch screen, /qs/<tok>), x:grow:q:<co>:<br>:<day>
//   req     x:grow:rq:<co> (+ picture x:grow:rqi:<co>:<id>)      insp  x:grow:ip:<co> (+ pictures x:grow:ipi:<co>:<id>:<n>), checklist x:grow:ic:<co>
//   quiz    in the handbook page (a.quiz), answers x:grow:kbq:<co>:<id> { u: { v, score, at } }
//   ideas   x:grow:id:<co> — a "without my name" idea keeps no user name at all; the sender sees the answer through the ids kept on their own device
import { P, S, J, kvGet, kvSet, kvDel, rid, kwDay, perm, users, branches, coName, limited, canGrow } from './grow.js';

const IMG = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const okImg = (s) => typeof s === 'string' && s.length < 450000 && IMG.test(s);

// ---------- 🎫 queue ----------
const qKey = (co, br, d) => `x:grow:q:${co}:${br}:${d || kwDay()}`;
const qGet = async (env, co, br) => P(await kvGet(env, qKey(co, br)), null) || { last: 0, lastBy: {}, list: [] };
// services: the customer picks one, the ticket gets its letter (T12, E05) and each desk calls only the services it serves; [] = no services, plain numbers
const DEF_SVC = [{ k: 'T', en: 'Transfer', ar: 'حوالة' }, { k: 'E', en: 'Exchange', ar: 'صرافة' }, { k: 'C', en: 'Companies', ar: 'شركات' }];
export const svcGet = async (env, co) => { const v = P(await kvGet(env, `x:grow:qsv:${co}`), null); return Array.isArray(v) ? v : DEF_SVC; };
const lab = (t) => (t.s || '') + t.n;
const isWait = (x) => !x.called && !x.skip;
const sOf = (x) => x.sv || x.s || '';                                       // the service a ticket waits for now (moved tickets keep their label)
const order = (a, b) => (b.pri ? 1 : 0) - (a.pri ? 1 : 0) || a.at - b.at;   // ⭐ priority first, then who came first
function newTicket(Q, s, walk, pri) { Q.lastBy = Q.lastBy || {}; const n = s ? (Q.lastBy[s] || 0) + 1 : (Q.last || 0) + 1; if (s) Q.lastBy[s] = n; else Q.last = n;
  const t = { id: rid(10), n, s: s || '', at: Date.now() }; if (walk) t.walk = 1; if (walk === 2) t.kiosk = 1; if (pri) t.pri = 1; Q.list.push(t); return t; }
function qPublic(Q) { const wait = Q.list.filter(isWait), called = Q.list.filter((x) => x.called).sort((a, b) => b.called - a.called);
  const served = Q.list.filter((x) => x.called), avg = served.length ? Math.round(served.reduce((a, x) => a + (x.called - x.at), 0) / served.length / 60e3) : 0;
  return { waiting: wait.length, now: called.slice(0, 5).map((x) => ({ n: lab(x), desk: x.desk || '', c: x.called })), avg }; }
// ⏳ tell the admins once per ticket when someone has waited more than 15 minutes (checked whenever a screen, a customer or a desk looks at the queue)
async function qAlert(env, co, br, Q, note, push) { const w = Q.list.filter(isWait).sort((a, b) => a.at - b.at)[0]; if (!w || Date.now() - w.at < 15 * 60e3 || Q.al === w.id) return;
  Q.al = w.id; await kvSet(env, qKey(co, br), JSON.stringify(Q)); const bn = ((await branches(env, co)).find((b) => b.id === br) || {}).name || br;
  try { await note(env, co, { t: `⏳ ${bn}: ${T15(w)} min waiting`, b: `${Q.list.filter(isWait).length} in the queue`, k: 'queue', href: 'queue.html' }); } catch (e) {} try { await push(env, co, 'high'); } catch (e) {} }
const T15 = (w) => Math.round((Date.now() - w.at) / 60e3);
// our rate list for the branch screen ticker (first price of each currency)
async function tickerRates(env, co) { const rl = P(await kvGet(env, `co:${co}:ratelist`), {}), o = [];
  for (const x of rl.list || []) { const t = (x.tiers || []).find((y) => parseFloat(String(y.from || '').replace(/,/g, '')) > 0); if (t && /^[A-Z]{3}$/.test(x.cur)) o.push({ c: x.cur, v: String(t.from).slice(0, 14), u: t.unit === 'k1000' ? 'k1000' : 'fc' }); }
  return o.slice(0, 30); }
const empOf = async (env, co, name) => { if (!name) return ''; const r = await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND act=1 AND lower(trim(name))=lower(trim(?)) LIMIT 1').bind(co, name).first().catch(() => null); return r ? String(r.id) : ''; };
export async function grow2Public(req, env, kind, tok, note, push) {
  if (kind === 'qk') {   // 🖥 the ticket kiosk at the door (a tablet): big service buttons, prints a ticket with a QR to follow on the phone
    const L = P(await kvGet(env, `x:grow:qkk:${tok}`), null); if (!L) return J({ error: 'This link is not working any more' }, 404);
    const br = (await branches(env, L.co)).find((b) => b.id === L.br), svcs = await svcGet(env, L.co), open = (P(await kvGet(env, `x:grow:qo:${L.co}:${L.br}`), { on: true })).on !== false, qt = await kvGet(env, `x:grow:qt:${L.co}:${L.br}`);
    if (req.method === 'GET') return J({ co: await coName(env, L.co), br: br ? br.name : '', open, svcs, ...qPublic(await qGet(env, L.co, L.br)) });
    if (!open) return J({ error: 'Tickets are closed now' }, 400);
    if (await limited(env, req, 'qk', 120)) return J({ error: 'Too many tickets. Please ask the staff.' }, 429);
    const b = await req.json().catch(() => ({})), s = svcs.length ? (svcs.find((x) => x.k === b.svc) || {}).k : ''; if (svcs.length && !s) return J({ error: 'Choose the service' }, 400);
    const Q = await qGet(env, L.co, L.br), t = newTicket(Q, s, 2); await kvSet(env, qKey(L.co, L.br), JSON.stringify(Q));
    const sv = svcs.find((x) => x.k === s), ahead = Q.list.filter((x) => isWait(x) && sOf(x) === s && x.id !== t.id).length;
    return J({ ok: true, n: lab(t), id: t.id, at: t.at, svc: sv ? { en: sv.en, ar: sv.ar } : null, ahead, follow: qt ? `/t/${qt}?id=${t.id}` : '' }); }
  if (kind === 'qs') { const L = P(await kvGet(env, `x:grow:qsk:${tok}`), null); if (!L) return J({ error: 'This link is not working any more' }, 404);
    const br = (await branches(env, L.co)).find((b) => b.id === L.br), Q = await qGet(env, L.co, L.br); await qAlert(env, L.co, L.br, Q, note, push);
    return J({ co: await coName(env, L.co), br: br ? br.name : '', ...qPublic(Q), rates: await tickerRates(env, L.co) }); }
  const L = P(await kvGet(env, `x:grow:qtk:${tok}`), null); if (!L) return J({ error: 'This link is not working any more' }, 404);
  const br = (await branches(env, L.co)).find((b) => b.id === L.br), k = qKey(L.co, L.br), url = new URL(req.url), svcs = await svcGet(env, L.co);
  if (req.method === 'GET') { const Q = await qGet(env, L.co, L.br), id = S(url.searchParams.get('id'), 12), mine = id && Q.list.find((x) => x.id === id); await qAlert(env, L.co, L.br, Q, note, push);
    const o = { co: await coName(env, L.co), br: br ? br.name : '', open: (P(await kvGet(env, `x:grow:qo:${L.co}:${L.br}`), { on: true })).on !== false, svcs, ...qPublic(Q) };
    if (mine) { const same = Q.list.filter((x) => isWait(x) && sOf(x) === sOf(mine)).sort(order), ahead = Math.max(0, same.findIndex((x) => x.id === mine.id)), sv = svcs.find((s) => s.k === sOf(mine));
      o.mine = { n: lab(mine), s: sOf(mine), moved: !!mine.mv, pri: !!mine.pri, svc: sv ? { en: sv.en, ar: sv.ar } : null, ahead, called: !!mine.called, desk: mine.desk || '', skip: !!mine.skip, done: !!mine.done, rated: mine.rated || 0, at: mine.at || 0 }; }
    return J(o); }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'rate') {   // ⭐ the customer rates the service from the ticket page, once per ticket; it goes to the Ratings page with the staff member who served
    const Q = await qGet(env, L.co, L.br), x = Q.list.find((y) => y.id === S(b.id, 12)); if (!x || !x.called) return J({ error: 'Ticket not found' }, 404); if (x.rated) return J({ error: 'Thank you — you already rated' }, 400);
    const s = Math.round(+b.s); if (!(s >= 1 && s <= 5)) return J({ error: 'Choose the stars' }, 400);
    x.rated = s; await kvSet(env, k, JSON.stringify(Q));
    const r = { id: rid(), at: Date.now(), br: L.br, e: await empOf(env, L.co, x.by), by: x.by || '', q: lab(x), s, c: S(b.c, 400), ph: S(b.ph, 20).replace(/[^\d+]/g, ''), tags: (Array.isArray(b.tags) ? b.tags : []).map((y) => S(y, 30)).slice(0, 5), src: 'queue' };
    const rk = `x:grow:rv:${L.co}`, A = P(await kvGet(env, rk), []); A.unshift(r); await kvSet(env, rk, JSON.stringify(A.slice(0, 3000)));
    if (s <= 2) { try { await note(env, L.co, { t: `⭐ ${s}/5 rating · ${br ? br.name : ''} · ${lab(x)}`, b: r.c || 'No comment', k: 'rate', href: 'ratings.html' }); } catch (e) {} try { await push(env, L.co, 'high'); } catch (e) {} }
    return J({ ok: true }); }
  if ((P(await kvGet(env, `x:grow:qo:${L.co}:${L.br}`), { on: true })).on === false) return J({ error: 'Tickets are closed now' }, 400);
  const s = svcs.length ? (svcs.find((x) => x.k === b.svc) || {}).k : ''; if (svcs.length && !s) return J({ error: 'Choose the service' }, 400);
  if (await limited(env, req, 'qt', 3)) return J({ error: 'You already took a ticket. Please wait for your number.' }, 429);
  const Q = await qGet(env, L.co, L.br), t = newTicket(Q, s); await kvSet(env, k, JSON.stringify(Q));
  return J({ ok: true, id: t.id, n: lab(t) });
}

// ---------- 🏆 quiz points for the scorecard (staff user ↔ employee by the same name) ----------
export async function quizBonus(env, co, L) {
  const U = await users(env, co), { results } = await env.DB.prepare('SELECT k, v FROM kv WHERE k>=? AND k<?').bind(`x:grow:kbq:${co}:`, `x:grow:kbq:${co}:\uffff`).all();
  const per = {}; for (const r of results || []) for (const [u, x] of Object.entries(P(r.v, {}))) (per[u] = per[u] || []).push(x.score);
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const x of L) { const u = U.find((y) => norm(y.name) === norm(x.name)); const s = u && per[u.u]; if (s && s.length) { x.quiz = Math.round(s.reduce((a, v) => a + v, 0) / s.length); x.pts = Math.min(100, x.pts + Math.round(x.quiz / 20)); } }
}

const DEF_CHECK = ['Branch clean and tidy', 'Rate board on and correct', 'Staff uniform and name badge', 'Cash count matches', 'Customer papers kept right', 'Waiting area and queue', 'Safety: cameras, alarm, safe', 'Staff greet customers'];
const DEF_CHECK_AR = ['الفرع نظيف ومرتب', 'لوحة الأسعار شغالة وصحيحة', 'زي الموظفين وبطاقة الاسم', 'عد النقد مطابق', 'أوراق العملاء محفوظة صح', 'منطقة الانتظار والطابور', 'الأمان: الكاميرات، الإنذار، الخزنة', 'الموظفين يرحبون بالعملاء'];

export async function grow2Api(req, env, me, note, push, url, b) {
  const co = me.co, v = url.searchParams.get('v') || '', act = b.act || '';
  const need = async (f) => { if (!(await canGrow(env, me, f))) throw Object.assign(new Error('You do not have this page. Ask the admin.'), { st: 403 }); };
  const brs = await branches(env, co), brN = (id) => (brs.find((x) => x.id === id) || {}).name || id || '';

  // ---------- 🎫 queue ----------
  if (v === 'queue' || /^q[A-Z]/.test(act)) {
    await need('queue'); const svcs = await svcGet(env, co);
    if (act === 'qSvc') { if (!me.admin) return J({ error: 'Admins only' }, 403); const L = (Array.isArray(b.svcs) ? b.svcs : []).map((x) => ({ k: S(x.k, 1).toUpperCase(), en: S(x.en, 24), ar: S(x.ar, 24) })).filter((x) => /^[A-Z]$/.test(x.k) && (x.en || x.ar));
      if (new Set(L.map((x) => x.k)).size !== L.length) return J({ error: 'Each service needs its own letter' }, 400); await kvSet(env, `x:grow:qsv:${co}`, JSON.stringify(L.slice(0, 6))); return J({ ok: true, svcs: L.slice(0, 6) }); }
    if (url.searchParams.get('all')) {   // 🗺 every branch live + staff performance today (admin)
      if (!me.admin) return J({ error: 'Admins only' }, 403); const out = [], staff = {};
      for (const x of brs) { const Q = await qGet(env, co, x.id); await qAlert(env, co, x.id, Q, note, push); const w = Q.list.filter(isWait).sort((a, c) => a.at - c.at), sv = Q.list.filter((y) => y.called), rt = Q.list.filter((y) => y.rated);
        const desks = [...new Set(Q.list.filter((y) => y.called && Date.now() - y.called < 30 * 60e3).map((y) => y.desk).filter(Boolean))];
        out.push({ id: x.id, name: x.name, open: (P(await kvGet(env, `x:grow:qo:${co}:${x.id}`), { on: true })).on !== false, waiting: w.length, longest: w[0] ? Math.round((Date.now() - w[0].at) / 60e3) : 0, desks, taken: Q.list.length, served: sv.length,
          wait: sv.length ? Math.round(sv.reduce((a, y) => a + (y.called - y.at), 0) / sv.length / 60e3) : 0, rate: rt.length ? +(rt.reduce((a, y) => a + y.rated, 0) / rt.length).toFixed(1) : null, now: sv.sort((a, c) => c.called - a.called).slice(0, 3).map((y) => ({ n: lab(y), desk: y.desk })) });
        for (const y of sv) { const kk = y.byU || y.by || '?', o = (staff[kk] = staff[kk] || { name: y.by || kk, br: new Set(), n: 0, svc: 0, svcN: 0, w: 0, r: 0, rN: 0 }); o.n++; o.br.add(x.name); o.w += y.called - y.at;
          if (y.done) { o.svc += y.done - y.called; o.svcN++; } if (y.rated) { o.r += y.rated; o.rN++; } } }
      return J({ branches: out, staff: Object.values(staff).map((o) => ({ name: o.name, br: [...o.br].join(', '), n: o.n, svc: o.svcN ? Math.round(o.svc / o.svcN / 60e3 * 10) / 10 : null, wait: Math.round(o.w / o.n / 60e3), rate: o.rN ? +(o.r / o.rN).toFixed(1) : null, rN: o.rN })).sort((a, c) => c.n - a.n) }); }
    if (url.searchParams.get('rep')) {   // 📊 rush report: tickets by weekday × hour, waits, and how many desks each hour needs to keep the wait under 10 min (admin)
      if (!me.admin) return J({ error: 'Admins only' }, 403); const days = Math.min(90, Math.max(7, +url.searchParams.get('days') || 30)), rb = S(url.searchParams.get('rb'), 40), from = kwDay(Date.now() - (days - 1) * 864e5);
      const { results } = await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE ?").bind(`x:grow:q:${co}:%`).all();
      const heat = Array.from({ length: 7 }, () => Array(24).fill(0)), dayCount = Array(7).fill(0), seen = new Set(), H = Array.from({ length: 24 }, () => ({ n: 0, w: 0, wN: 0, sv: 0, svN: 0, desks: 0, dk: 0 })), byBr = {}, bySv = {}, byDay = {};
      for (const r of results || []) { const m = /^x:grow:q:[^:]+:(.+):(\d{4}-\d{2}-\d{2})$/.exec(r.k); if (!m || m[2] < from || (rb && m[1] !== rb)) continue; const Q = P(r.v, null); if (!Q || !Q.list) continue;
        const dow = new Date(m[2] + 'T12:00:00Z').getUTCDay(); if (!seen.has(m[2])) { seen.add(m[2]); dayCount[dow]++; } const bo = (byBr[m[1]] = byBr[m[1]] || { n: 0, w: 0, wN: 0 }), dy = (byDay[m[2]] = byDay[m[2]] || { n: 0, w: 0, wN: 0 }), hd = {};
        for (const x of Q.list) { const h = new Date(x.at + 3 * 3600e3).getUTCHours(); heat[dow][h]++; H[h].n++; bo.n++; dy.n++; const sk = x.s || '-'; bySv[sk] = (bySv[sk] || 0) + 1;
          if (x.called) { const w = x.called - x.at; H[h].w += w; H[h].wN++; bo.w += w; bo.wN++; dy.w += w; dy.wN++; if (x.desk) { const ch = new Date(x.called + 3 * 3600e3).getUTCHours(); (hd[ch] = hd[ch] || new Set()).add(x.desk); } }
          if (x.done && x.called) { H[h].sv += x.done - x.called; H[h].svN++; } }
        for (const [h, s] of Object.entries(hd)) { H[h].desks += s.size; H[h].dk++; } }
      const nDays = seen.size, svAll = H.reduce((a, o) => a + o.sv, 0), svN = H.reduce((a, o) => a + o.svN, 0), svcMin = svN ? svAll / svN / 60e3 : 5;
      const hours = H.map((o, h) => { const perDay = nDays ? o.n / nDays : 0, peakDay = Math.max(0, ...heat.map((row, d) => (dayCount[d] ? row[h] / dayCount[d] : 0))), sMin = o.svN ? o.sv / o.svN / 60e3 : svcMin;
        return { h, n: o.n, perDay: +perDay.toFixed(1), peak: +peakDay.toFixed(1), wait: o.wN ? Math.round(o.w / o.wN / 60e3) : null, service: +sMin.toFixed(1), desksUsed: o.dk ? +(o.desks / o.dk).toFixed(1) : null, need: peakDay ? Math.max(1, Math.ceil((peakDay * sMin) / 60 / 0.8)) : 0 }; }).filter((o) => o.n);
      return J({ days, from, nDays, svcMin: +svcMin.toFixed(1), svcs, dayCount, heat, hours, branches: Object.entries(byBr).map(([id, o]) => ({ id, name: brN(id), n: o.n, perDay: nDays ? +(o.n / nDays).toFixed(1) : 0, wait: o.wN ? Math.round(o.w / o.wN / 60e3) : null })).sort((a, c) => c.n - a.n),
        bySvc: bySv, byDay: Object.entries(byDay).sort().map(([d, o]) => ({ d, n: o.n, wait: o.wN ? Math.round(o.w / o.wN / 60e3) : null })), allBranches: brs }); }
    const br = S(b.br || url.searchParams.get('br') || (brs[0] || {}).id, 40); if (!brs.some((x) => x.id === br)) return J({ error: 'Branch not found' }, 400);
    const k = qKey(co, br); let Q = await qGet(env, co, br), ch = false;
    const mk = async (pre, renew) => { const old = await kvGet(env, `x:grow:${pre}:${co}:${br}`); if (old && !renew) return; if (old) await kvDel(env, `x:grow:${pre}k:${old}`); const t = rid(16); await kvSet(env, `x:grow:${pre}k:${t}`, JSON.stringify({ co, br })); await kvSet(env, `x:grow:${pre}:${co}:${br}`, t); };
    if (act === 'qLink') { if (!me.admin) return J({ error: 'Admins only' }, 403); await mk('qt', !!b.renew); await mk('qs', !!b.renew); await mk('qk', !!b.renew); }
    if (act === 'qKiosk') { if (!me.admin) return J({ error: 'Admins only' }, 403); await mk('qk', false); }
    if (act === 'qOpen') await kvSet(env, `x:grow:qo:${co}:${br}`, JSON.stringify({ on: !!b.on }));
    const desk = S(b.desk, 10), mySv = Array.isArray(b.svcs) && b.svcs.length ? b.svcs.map((x) => S(x, 1)) : null;   // services this desk serves (null = all)
    if (act === 'qNext') { const ok = (x) => isWait(x) && (!x.toDesk || x.toDesk === desk) && (x.toDesk === desk || !mySv || !svcs.length || mySv.includes(sOf(x))), t = Q.list.filter(ok).sort((a, c) => (c.toDesk === desk ? 1 : 0) - (a.toDesk === desk ? 1 : 0) || order(a, c))[0]; for (const x of Q.list) if (x.called && !x.done && x.desk === desk) { x.done = Date.now(); }
      if (t) { t.called = Date.now(); t.desk = desk; t.by = me.name; t.byU = me.u; } ch = true; }
    if (act === 'qWalk') { const s = svcs.length ? (svcs.find((x) => x.k === b.svc) || svcs[0]).k : ''; newTicket(Q, s, true, !!b.pri); ch = true; }   // a ticket for a customer without a phone
    const x = Q.list.find((y) => y.id === b.id);
    if (act === 'qAgain' && x) { x.called = Date.now(); x.desk = desk || x.desk; x.by = me.name; x.byU = me.u; delete x.done; delete x.skip; ch = true; }   // 🔔 recall any number (also an old or 'not here' one) to this desk
    if (act === 'qSkip' && x) { x.skip = Date.now(); x.called = x.called || 0; ch = true; }
    if (act === 'qBack' && x) { delete x.skip; ch = true; }
    if (act === 'qDone' && x) { x.done = Date.now(); ch = true; }
    if (act === 'qPri' && x) { if (x.pri) delete x.pri; else x.pri = 1; ch = true; }   // ⭐ priority on/off for a waiting ticket
    if (act === 'qMove' && x) {   // ↪ send the customer to another service or desk; they keep their number and go to the front
      const to = svcs.length ? (svcs.find((s) => s.k === b.to) || {}).k || sOf(x) : ''; const td = S(b.toDesk, 10);
      x.mv = { from: sOf(x), desk: x.desk || '', by: me.name, at: Date.now() }; x.sv = to; x.pri = 1; delete x.called; delete x.done; delete x.skip; delete x.rated; x.desk = ''; if (td) x.toDesk = td; else delete x.toDesk; ch = true; }
    if (act === 'qReset') { if (!me.admin) return J({ error: 'Admins only' }, 403); Q = { last: 0, lastBy: {}, list: [] }; ch = true; }
    if (ch) await kvSet(env, k, JSON.stringify(Q)); else await qAlert(env, co, br, Q, note, push);
    const served = Q.list.filter((y) => y.called), done = Q.list.filter((y) => y.done && y.called), rated = Q.list.filter((y) => y.rated);
    const hours = {}; for (const y of served) { const h = new Date(y.at + 3 * 3600e3).getUTCHours(); const o = (hours[h] = hours[h] || { n: 0, w: 0 }); o.n++; o.w += y.called - y.at; }
    return J({ admin: me.admin, br, branches: brs, svcs, qt: await kvGet(env, `x:grow:qt:${co}:${br}`), qs: await kvGet(env, `x:grow:qs:${co}:${br}`), qk: await kvGet(env, `x:grow:qk:${co}:${br}`), open: (P(await kvGet(env, `x:grow:qo:${co}:${br}`), { on: true })).on !== false,
      list: Q.list.map((y) => ({ id: y.id, n: lab(y), s: sOf(y), pri: !!y.pri, mv: y.mv ? y.mv.from || '' : null, toDesk: y.toDesk || '', kiosk: !!y.kiosk, at: y.at, called: y.called || 0, desk: y.desk || '', skip: !!y.skip, done: y.done || 0, walk: !!y.walk, by: y.by || '', rated: y.rated || 0 })),
      stats: { taken: Q.list.length, served: served.length, wait: served.length ? Math.round(served.reduce((a, y) => a + (y.called - y.at), 0) / served.length / 60e3) : 0, service: done.length ? Math.round(done.reduce((a, y) => a + (y.done - y.called), 0) / done.length / 60e3) : 0, hours,
        rate: rated.length ? +(rated.reduce((a, y) => a + y.rated, 0) / rated.length).toFixed(1) : null, rated: rated.length } });
  }

  // ---------- 🛠 branch requests ----------
  if (v === 'req' || /^req/.test(act)) {
    await need('req'); const k = `x:grow:rq:${co}`; const A = P(await kvGet(env, k), []);
    if (act === 'reqAdd') { const t = S(b.t, 140); if (!t) return J({ error: 'Write what you need' }, 400); if (!brs.some((x) => x.id === b.br)) return J({ error: 'Choose the branch' }, 400);
      const r = { id: rid(), at: Date.now(), u: me.u, by: me.name, br: b.br, kind: b.kind === 'supply' ? 'supply' : 'fix', t, d: S(b.d, 1000), qty: S(b.qty, 40), pri: b.pri === 'urgent' ? 'urgent' : 'normal', st: 'new', notes: [], img: okImg(b.img) };
      if (r.img) await kvSet(env, `x:grow:rqi:${co}:${r.id}`, b.img); A.unshift(r); await kvSet(env, k, JSON.stringify(A.slice(0, 1500)));
      if (!me.admin) { try { await note(env, co, { t: `${r.kind === 'fix' ? '🛠' : '📦'} ${r.pri === 'urgent' ? 'URGENT · ' : ''}${brN(r.br)}: ${r.t}`, b: `${me.name}${r.d ? ' · ' + r.d.slice(0, 80) : ''}`, k: 'req', href: 'requests.html' }); } catch (e) {} if (r.pri === 'urgent') { try { await push(co); } catch (e) {} } } }
    const x = A.find((y) => y.id === b.id);
    if (act === 'reqSet' && x) { if (!me.admin) return J({ error: 'Only the admin changes the status' }, 403); if (!['new', 'doing', 'done', 'no'].includes(b.st)) return J({ error: 'Bad status' }, 400);
      x.st = b.st; if (b.st === 'done') x.doneAt = Date.now(); if (S(b.n, 400)) x.notes.push({ at: Date.now(), n: me.name, t: S(b.n, 400) }); await kvSet(env, k, JSON.stringify(A)); }
    if (act === 'reqNote' && x && (me.admin || x.u === me.u)) { const t = S(b.n, 400); if (t) { x.notes.push({ at: Date.now(), n: me.name, t }); await kvSet(env, k, JSON.stringify(A)); } }
    if (act === 'reqDel' && x && (me.admin || (x.u === me.u && x.st === 'new'))) { await kvSet(env, k, JSON.stringify(A.filter((y) => y.id !== x.id))); await kvDel(env, `x:grow:rqi:${co}:${x.id}`); return J({ ok: true }); }
    if (v === 'req' && url.searchParams.get('img')) { const id = S(url.searchParams.get('img'), 12), r = A.find((y) => y.id === id); if (!r || (!me.admin && r.u !== me.u)) return J({ error: 'Not found' }, 404); return J({ img: await kvGet(env, `x:grow:rqi:${co}:${id}`) }); }
    const L = (me.admin ? A : A.filter((y) => y.u === me.u)).map((y) => ({ ...y, brN: brN(y.br) })), done = A.filter((y) => y.st === 'done' && y.doneAt);
    return J({ admin: me.admin, branches: brs, list: L.slice(0, 400), avgDays: done.length ? Math.round((done.reduce((a, y) => a + (y.doneAt - y.at), 0) / done.length / 864e5) * 10) / 10 : 0 });
  }

  // ---------- 📋 branch visits ----------
  if (v === 'insp' || /^insp/.test(act)) {
    await need('insp'); const k = `x:grow:ip:${co}`, A = P(await kvGet(env, k), []);
    const ck = P(await kvGet(env, `x:grow:ic:${co}`), null), CHECK = Array.isArray(ck) && ck.length ? ck : DEF_CHECK.map((en, i) => ({ en, ar: DEF_CHECK_AR[i] }));
    if (act === 'inspCheck') { if (!me.admin) return J({ error: 'Admins only' }, 403); const L = (Array.isArray(b.list) ? b.list : []).map((x) => ({ en: S(x.en, 80), ar: S(x.ar, 80) })).filter((x) => x.en || x.ar).slice(0, 30); await kvSet(env, `x:grow:ic:${co}`, JSON.stringify(L)); return J({ ok: true }); }
    if (act === 'inspAdd') { if (!brs.some((x) => x.id === b.br)) return J({ error: 'Choose the branch' }, 400);
      const items = CHECK.map((c, i) => { const it = (Array.isArray(b.items) ? b.items : [])[i] || {}; const s = [0, 1, 2].includes(+it.s) ? +it.s : null; return { k: c.en || c.ar, ar: c.ar, s, n: S(it.n, 200) }; });
      const rated = items.filter((x) => x.s !== null); if (!rated.length) return J({ error: 'Rate at least one point' }, 400);
      const r = { id: rid(), at: Date.now(), u: me.u, by: me.name, br: b.br, items, score: Math.round((rated.reduce((a, x) => a + x.s, 0) / (rated.length * 2)) * 100), note: S(b.note, 1000), pics: 0 };
      const pics = (Array.isArray(b.pics) ? b.pics : []).filter(okImg).slice(0, 4); r.pics = pics.length; for (let i = 0; i < pics.length; i++) await kvSet(env, `x:grow:ipi:${co}:${r.id}:${i}`, pics[i]);
      A.unshift(r); await kvSet(env, k, JSON.stringify(A.slice(0, 1000)));
      if (r.score < 70) { try { await note(env, co, { t: `📋 ${brN(r.br)} visit: ${r.score}%`, b: `${me.name} · ${items.filter((x) => x.s === 0).map((x) => x.k).slice(0, 3).join(', ')}`, k: 'insp', href: 'visits.html' }); } catch (e) {} } }
    if (act === 'inspDel') { const x = A.find((y) => y.id === b.id); if (x && (me.admin || x.u === me.u)) { await kvSet(env, k, JSON.stringify(A.filter((y) => y.id !== x.id))); for (let i = 0; i < (x.pics || 0); i++) await kvDel(env, `x:grow:ipi:${co}:${x.id}:${i}`); } return J({ ok: true }); }
    if (v === 'insp' && url.searchParams.get('pic')) { const [id, n] = S(url.searchParams.get('pic'), 20).split('.'); return J({ img: await kvGet(env, `x:grow:ipi:${co}:${id}:${+n || 0}`) }); }
    const per = {}; for (const r of A) { const o = (per[r.br] = per[r.br] || { n: 0, s: 0, last: null }); o.n++; o.s += r.score; if (!o.last || r.at > o.last.at) o.last = r; }
    return J({ admin: me.admin, check: CHECK, branches: brs.map((x) => { const o = per[x.id]; return { ...x, n: o ? o.n : 0, avg: o ? Math.round(o.s / o.n) : null, last: o ? { at: o.last.at, score: o.last.score, by: o.last.by } : null }; }),
      list: A.slice(0, 300).map((r) => ({ ...r, brN: brN(r.br) })) });
  }

  // ---------- 📝 handbook quiz ----------
  if (act === 'kbQuiz') {
    await need('kb'); const a = P(await kvGet(env, `x:grow:kb:${co}`), []).find((x) => x.id === b.id); if (!a || !(a.quiz || []).length) return J({ error: 'No quiz on this page' }, 400);
    const ans = Array.isArray(b.ans) ? b.ans : [], right = a.quiz.map((q, i) => +ans[i] === q.c), score = Math.round((right.filter(Boolean).length / a.quiz.length) * 100);
    const kq = `x:grow:kbq:${co}:${a.id}`, R = P(await kvGet(env, kq), {}), old = R[me.u]; R[me.u] = { v: a.ver, score, at: Date.now(), tries: (old && old.v === a.ver ? old.tries || 1 : 0) + 1 }; await kvSet(env, kq, JSON.stringify(R));
    return J({ score, pass: score >= 80, right });
  }

  // ---------- 💡 staff ideas ----------
  if (v === 'ideas' || /^idea/.test(act)) {
    await need('ideas'); const k = `x:grow:id:${co}`, A = P(await kvGet(env, k), []);
    if (act === 'ideaAdd') { const t = S(b.t, 1500); if (t.length < 5) return J({ error: 'Write a bit more' }, 400);
      const r = { id: rid(12), at: Date.now(), kind: b.kind === 'complaint' ? 'complaint' : 'idea', t, anon: !!b.anon, st: 'new' }; if (!r.anon) { r.u = me.u; r.n = me.name; }
      A.unshift(r); await kvSet(env, k, JSON.stringify(A.slice(0, 1000)));
      try { await note(env, co, { t: `${r.kind === 'idea' ? '💡 New idea' : '📣 New complaint'}${r.anon ? '' : ' · ' + me.name}`, b: t.slice(0, 100), k: 'idea', href: 'ideas.html' }); } catch (e) {}
      return J({ ok: true, id: r.id }); }
    const x = A.find((y) => y.id === b.id);
    if (act === 'ideaSet' && x) { if (!me.admin) return J({ error: 'Admins only' }, 403); if (['new', 'study', 'ok', 'done', 'no'].includes(b.st)) x.st = b.st; if (typeof b.reply === 'string') { x.reply = S(b.reply, 1000); x.rAt = Date.now(); x.rBy = me.name; } await kvSet(env, k, JSON.stringify(A)); }
    const mine = S(url.searchParams.get('mine'), 400).split(',').filter(Boolean);
    const L = me.admin ? A : A.filter((y) => y.u === me.u || mine.includes(y.id));
    return J({ admin: me.admin, list: L.slice(0, 300).map((y) => ({ ...y, u: undefined })) });
  }
  return J({ error: 'Unknown' }, 400);
}
