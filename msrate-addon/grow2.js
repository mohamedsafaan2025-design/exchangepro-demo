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
const qGet = async (env, co, br) => P(await kvGet(env, qKey(co, br)), null) || { last: 0, list: [] };
function qPublic(Q) { const wait = Q.list.filter((x) => !x.called && !x.skip), called = Q.list.filter((x) => x.called).sort((a, b) => b.called - a.called);
  const served = Q.list.filter((x) => x.called), avg = served.length ? Math.round(served.reduce((a, x) => a + (x.called - x.at), 0) / served.length / 60e3) : 0;
  return { waiting: wait.length, now: called.slice(0, 5).map((x) => ({ n: x.n, desk: x.desk || '' })), avg }; }
export async function grow2Public(req, env, kind, tok, note, push) {
  if (kind === 'qs') { const L = P(await kvGet(env, `x:grow:qsk:${tok}`), null); if (!L) return J({ error: 'This link is not working any more' }, 404);
    const br = (await branches(env, L.co)).find((b) => b.id === L.br); return J({ co: await coName(env, L.co), br: br ? br.name : '', ...qPublic(await qGet(env, L.co, L.br)) }); }
  const L = P(await kvGet(env, `x:grow:qtk:${tok}`), null); if (!L) return J({ error: 'This link is not working any more' }, 404);
  const br = (await branches(env, L.co)).find((b) => b.id === L.br), k = qKey(L.co, L.br), url = new URL(req.url);
  if (req.method === 'GET') { const Q = await qGet(env, L.co, L.br), id = S(url.searchParams.get('id'), 12), mine = id && Q.list.find((x) => x.id === id);
    const o = { co: await coName(env, L.co), br: br ? br.name : '', open: (P(await kvGet(env, `x:grow:qo:${L.co}:${L.br}`), { on: true })).on !== false, ...qPublic(Q) };
    if (mine) { const ahead = Q.list.filter((x) => !x.called && !x.skip && x.n < mine.n).length; o.mine = { n: mine.n, ahead, called: !!mine.called, desk: mine.desk || '', skip: !!mine.skip, done: !!mine.done }; }
    return J(o); }
  if ((P(await kvGet(env, `x:grow:qo:${L.co}:${L.br}`), { on: true })).on === false) return J({ error: 'Tickets are closed now' }, 400);
  if (await limited(env, req, 'qt', 3)) return J({ error: 'You already took a ticket. Please wait for your number.' }, 429);
  const b = await req.json().catch(() => ({})), Q = await qGet(env, L.co, L.br), t = { id: rid(10), n: Q.last + 1, at: Date.now(), svc: S(b.svc, 30) };
  Q.last = t.n; Q.list.push(t); await kvSet(env, k, JSON.stringify(Q));
  return J({ ok: true, id: t.id, n: t.n });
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
    await need('queue'); const br = S(b.br || url.searchParams.get('br') || (brs[0] || {}).id, 40); if (!brs.some((x) => x.id === br)) return J({ error: 'Branch not found' }, 400);
    const k = qKey(co, br); let Q = await qGet(env, co, br), ch = false;
    const mk = async (pre, renew) => { const old = await kvGet(env, `x:grow:${pre}:${co}:${br}`); if (old && !renew) return; if (old) await kvDel(env, `x:grow:${pre}k:${old}`); const t = rid(16); await kvSet(env, `x:grow:${pre}k:${t}`, JSON.stringify({ co, br })); await kvSet(env, `x:grow:${pre}:${co}:${br}`, t); };
    if (act === 'qLink') { if (!me.admin) return J({ error: 'Admins only' }, 403); await mk('qt', !!b.renew); await mk('qs', !!b.renew); }
    if (act === 'qOpen') await kvSet(env, `x:grow:qo:${co}:${br}`, JSON.stringify({ on: !!b.on }));
    const desk = S(b.desk, 10);
    if (act === 'qNext') { const t = Q.list.filter((x) => !x.called && !x.skip).sort((a, c) => a.n - c.n)[0]; for (const x of Q.list) if (x.called && !x.done && x.desk === desk) { x.done = Date.now(); }
      if (t) { t.called = Date.now(); t.desk = desk; t.by = me.name; } ch = true; }
    if (act === 'qWalk') { const t = { id: rid(10), n: Q.last + 1, at: Date.now(), walk: 1 }; Q.last = t.n; Q.list.push(t); ch = true; }   // a ticket for a customer without a phone
    const x = Q.list.find((y) => y.id === b.id);
    if (act === 'qAgain' && x) { x.called = Date.now(); x.desk = desk || x.desk; ch = true; }
    if (act === 'qSkip' && x) { x.skip = Date.now(); x.called = x.called || 0; ch = true; }
    if (act === 'qBack' && x) { delete x.skip; ch = true; }
    if (act === 'qDone' && x) { x.done = Date.now(); ch = true; }
    if (act === 'qReset') { if (!me.admin) return J({ error: 'Admins only' }, 403); Q = { last: 0, list: [] }; ch = true; }
    if (ch) await kvSet(env, k, JSON.stringify(Q));
    const served = Q.list.filter((y) => y.called), done = Q.list.filter((y) => y.done && y.called);
    const hours = {}; for (const y of served) { const h = new Date(y.at + 3 * 3600e3).getUTCHours(); const o = (hours[h] = hours[h] || { n: 0, w: 0 }); o.n++; o.w += y.called - y.at; }
    return J({ admin: me.admin, br, branches: brs, qt: await kvGet(env, `x:grow:qt:${co}:${br}`), qs: await kvGet(env, `x:grow:qs:${co}:${br}`), open: (P(await kvGet(env, `x:grow:qo:${co}:${br}`), { on: true })).on !== false,
      list: Q.list.map((y) => ({ id: y.id, n: y.n, at: y.at, called: y.called || 0, desk: y.desk || '', skip: !!y.skip, done: y.done || 0, walk: !!y.walk, by: y.by || '' })),
      stats: { taken: Q.list.length, served: served.length, wait: served.length ? Math.round(served.reduce((a, y) => a + (y.called - y.at), 0) / served.length / 60e3) : 0, service: done.length ? Math.round(done.reduce((a, y) => a + (y.done - y.called), 0) / done.length / 60e3) : 0, hours } });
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
