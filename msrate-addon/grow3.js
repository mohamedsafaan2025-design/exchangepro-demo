// 🌐 public "Branches now" page · 🔔 customer rate alerts · 🔑 branch open & close with photos   (same "who can see" list as grow.js)
//   bpage  x:grow:bp:<co> ⇄ x:grow:bpk:<tok> (public /b/<tok>), x:grow:bpc:<co> {br: {map, hours}} (admin)
//   alerts x:grow:ra:<co> [{id, ep, cur, v, dir, at, lang, hit, msg}] — a customer's phone subscribes to web push on /b/<tok>; the minute timer
//          compares our rate list and sends an empty push signed with the system's VAPID key; the page's own service worker (/b/sw.js) asks for the text
//   oc     x:grow:occ:<co> {open:[..], close:[..], br:{id:{open:'09:00', close:'22:00', off:[5]}}}, x:grow:oc:<co>:<day> [{id, br, kind, at, u, by, items:[0|1], note, pics}],
//          pictures x:grow:oci:<co>:<id>:<n>, late alerts once a day per branch and kind (x:grow:ocal:<co>:<day>)
import { P, S, J, kvGet, kvSet, kvDel, rid, kwDay, branches, coName, limited, canGrow } from './grow.js';
import { vapidHeader } from './push.js';
const IMG = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/, okImg = (s) => typeof s === 'string' && s.length < 450000 && IMG.test(s);
const kwNow = () => new Date(Date.now() + 3 * 3600e3), hm = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m ? +m[1] * 60 + +m[2] : null; };
const num = (x) => { const n = parseFloat(String(x == null ? '' : x).replace(/,/g, '')); return n > 0 ? n : null; };

// our rate list: first price of each currency ({c, v, u}); fc = units per 1 KWD (higher is better for the customer), k1000 = KWD per 1000 units (lower is better)
async function ourRates(env, co) { const rl = P(await kvGet(env, `co:${co}:ratelist`), {}), o = [];
  for (const x of rl.list || []) { const t = (x.tiers || []).find((y) => num(y.from)); if (t && /^[A-Z]{3}$/.test(x.cur)) o.push({ c: x.cur, v: num(t.from), u: t.unit === 'k1000' ? 'k1000' : 'fc', s: String(t.from) }); }
  return { at: rl.at || null, list: o }; }
const qKey = (co, br) => `x:grow:q:${co}:${br}:${kwDay()}`;

// ---------- public ----------
export async function grow3Public(req, env, kind, tok, note, push) {
  const url = new URL(req.url);
  if (kind === 'bp') { const L = P(await kvGet(env, `x:grow:bpk:${tok}`), null); if (!L) return J({ error: 'This link is not working any more' }, 404); const co = L.co;
    if (req.method === 'GET' && url.searchParams.get('msg')) {   // the service worker asks for the alert text after an empty push
      const ep = S(url.searchParams.get('ep'), 600), A = P(await kvGet(env, `x:grow:ra:${co}`), []), out = []; let ch = false;
      for (const a of A) if (a.ep === ep && a.msg && !a.sent) { out.push({ id: a.id, t: a.msg.t, b: a.msg.b }); a.sent = Date.now(); ch = true; }
      if (ch) await kvSet(env, `x:grow:ra:${co}`, JSON.stringify(A)); return J({ list: out, url: '/b/' + tok }); }
    if (req.method === 'GET') {
      const raw = P(await kvGet(env, `co:${co}:branches`), []).filter((b) => b && b.id && b.on !== false), cfg = P(await kvGet(env, `x:grow:bpc:${co}`), {}), V = P(await kvGet(env, 'push:vapid'), null);
      const list = []; for (const b of raw) { const id = String(b.id), Q = P(await kvGet(env, qKey(co, id)), null), c = cfg[id] || {}; if (c.hide) continue;
        const wait = Q ? Q.list.filter((x) => !x.called && !x.skip) : [], sv = Q ? Q.list.filter((x) => x.called) : [], qt = await kvGet(env, `x:grow:qt:${co}:${id}`), open = (P(await kvGet(env, `x:grow:qo:${co}:${id}`), { on: true })).on !== false;
        list.push({ id, name: b.name || id, area: S(b.area, 60), phone: S(b.phone, 20), map: S(c.map, 300), hours: S(c.hours, 60), waiting: wait.length, wait: sv.length ? Math.round(sv.reduce((a, x) => a + (x.called - x.at), 0) / sv.length / 60e3) : null, ticket: qt && open && Q ? '/t/' + qt : qt && open ? '/t/' + qt : '' }); }
      const R = await ourRates(env, co);
      return J({ co: await coName(env, co), branches: list, rates: R.list.map((r) => ({ c: r.c, v: r.s, u: r.u })), ratesAt: R.at, vapid: V && V.pub ? V.pub : null }); }
    const b = await req.json().catch(() => ({}));
    if (b.act === 'alert') {   // 🔔 a customer asks to be told when our rate reaches their number
      const ep = S(b.sub && b.sub.endpoint, 600); if (!/^https:\/\//.test(ep)) return J({ error: 'Allow notifications first' }, 400);
      const R = await ourRates(env, co), r = R.list.find((x) => x.c === S(b.cur, 3)); if (!r) return J({ error: 'Choose a currency' }, 400); const v = num(b.v); if (!v) return J({ error: 'Write the rate you want' }, 400);
      if (await limited(env, req, 'ra', 10)) return J({ error: 'Too many alerts. Try again later.' }, 429);
      const A = P(await kvGet(env, `x:grow:ra:${co}`), []).filter((a) => Date.now() - a.at < 31 * 864e5); if (A.filter((a) => a.ep === ep && !a.hit).length >= 3) return J({ error: 'You can have 3 alerts at a time' }, 400);
      const a = { id: rid(10), ep, cur: r.c, v, dir: r.u === 'fc' ? 'up' : 'down', u: r.u, at: Date.now(), lang: b.lang === 'ar' ? 'ar' : 'en', hit: 0 };
      if ((a.dir === 'up' && r.v >= v) || (a.dir === 'down' && r.v <= v)) return J({ error: a.lang === 'ar' ? 'السعر الحين وصل هالرقم' : 'Our rate is already there' }, 400);
      A.unshift(a); await kvSet(env, `x:grow:ra:${co}`, JSON.stringify(A.slice(0, 3000))); return J({ ok: true, id: a.id }); }
    if (b.act === 'mine') { const ep = S(b.ep, 600); return J({ list: P(await kvGet(env, `x:grow:ra:${co}`), []).filter((a) => a.ep === ep && !a.hit).map((a) => ({ id: a.id, cur: a.cur, v: a.v, dir: a.dir })) }); }
    if (b.act === 'unalert') { const ep = S(b.ep, 600), A = P(await kvGet(env, `x:grow:ra:${co}`), []); await kvSet(env, `x:grow:ra:${co}`, JSON.stringify(A.filter((a) => !(a.ep === ep && a.id === S(b.id, 12))))); return J({ ok: true }); }
    return J({ error: 'Unknown' }, 400); }
  return J({ error: 'Not found' }, 404);
}
export const SW_JS = `// MS Rate · customer rate alerts (scope /b/)
self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => e.waitUntil((async () => { const tok = new URL(self.location).searchParams.get('t') || ''; let L = [], u = '/b/' + tok;
  try { const s = await self.registration.pushManager.getSubscription(); const r = await fetch('/api/x/gpub/bp/' + tok + '?msg=1&ep=' + encodeURIComponent(s ? s.endpoint : '')); const j = await r.json(); L = j.list || []; u = j.url || u; } catch (x) {}
  if (!L.length) L = [{ id: 'x', t: 'Rate alert · تنبيه السعر', b: 'Open to see today\\'s rates · افتح وشوف أسعار اليوم' }];
  for (const m of L) await self.registration.showNotification(m.t, { body: m.b, tag: 'ra-' + m.id, data: { url: u } }); })()));
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(self.clients.openWindow((e.notification.data && e.notification.data.url) || '/')); });`;

// ---------- minute timer: rate alerts + open/close late alerts ----------
export async function grow3Tick(env, note, push) {
  const { results } = await env.DB.prepare("SELECT k FROM kv WHERE k LIKE 'x:grow:ra:%' OR k LIKE 'x:grow:occ:%'").all();
  const cos = new Set((results || []).map((r) => r.k.split(':')[3]).filter((c) => /^\w{1,20}$/.test(c)));
  for (const co of cos) {
    // 🔔 rate alerts
    const A = P(await kvGet(env, `x:grow:ra:${co}`), []);
    if (A.length) { const R = await ourRates(env, co), by = Object.fromEntries(R.list.map((r) => [r.c, r])); let ch = false;
      for (const a of A) { if (a.hit) continue; if (Date.now() - a.at > 30 * 864e5) { a.hit = -1; ch = true; continue; } const r = by[a.cur]; if (!r) continue;
        if ((a.dir === 'up' && r.v >= a.v) || (a.dir === 'down' && r.v <= a.v)) { a.hit = Date.now(); ch = true;
          a.msg = a.lang === 'ar' ? { t: `🔔 ${a.cur} وصل ${r.s}`, b: r.u === 'fc' ? `1 دينار = ${r.s} ${a.cur} — سعرنا اليوم وصل للي طلبته (${a.v}).` : `1000 ${a.cur} = ${r.s} دينار — سعرنا اليوم وصل للي طلبته (${a.v}).` }
            : { t: `🔔 ${a.cur} reached ${r.s}`, b: r.u === 'fc' ? `1 KWD = ${r.s} ${a.cur} — our rate reached your ${a.v}.` : `1000 ${a.cur} = ${r.s} KWD — our rate reached your ${a.v}.` };
          try { const auth = await vapidHeader(env, a.ep); if (auth) { const res = await fetch(a.ep, { method: 'POST', headers: { Authorization: auth, TTL: '43200', Urgency: 'high', 'Content-Length': '0' } }); if (res.status === 404 || res.status === 410) a.gone = 1; } } catch (e) {} } }
      if (ch) await kvSet(env, `x:grow:ra:${co}`, JSON.stringify(A.filter((a) => !a.gone && (!a.hit || Date.now() - (a.hit > 0 ? a.hit : a.at) < 7 * 864e5)).slice(0, 3000))); }
    // 🔑 open/close late alerts
    const C = P(await kvGet(env, `x:grow:occ:${co}`), null); if (!C || !C.br) continue;
    const now = kwNow(), mins = now.getUTCHours() * 60 + now.getUTCMinutes(), d = kwDay(), dow = now.getUTCDay(), done = P(await kvGet(env, `x:grow:oc:${co}:${d}`), []), alk = `x:grow:ocal:${co}:${d}`, al = P(await kvGet(env, alk), {}); let ach = false;
    const brs = await branches(env, co);
    for (const [id, c] of Object.entries(C.br)) { if (!brs.some((b) => b.id === id) || (c.off || []).includes(dow)) continue; const bn = (brs.find((b) => b.id === id) || {}).name || id;
      for (const [kind, lim, grace] of [['open', hm(c.open), 15], ['close', hm(c.close), 30]]) { if (lim == null || mins < lim + grace || mins > lim + 240 || al[id + kind]) continue;
        if (done.some((x) => x.br === id && x.kind === kind)) continue; al[id + kind] = 1; ach = true;
        try { await note(env, co, { t: kind === 'open' ? `🔑 ${bn}: not opened yet (${c.open})` : `🔒 ${bn}: closing not done (${c.close})`, b: kind === 'open' ? 'No opening checklist yet' : 'No closing checklist yet', k: 'oc', href: 'openclose.html' }); } catch (e) {}
        try { await push(env, co, 'high'); } catch (e) {} } }
    if (ach) await kvSet(env, alk, JSON.stringify(al)); }
}

// ---------- staff ----------
const DEF_OPEN = ['Rate board on and correct', 'Safe opened, cash counted', 'Cameras and alarm working', 'Counters and system ready', 'Branch clean, lights on'];
const DEF_CLOSE = ['Cash counted and in the safe', 'Safe locked', 'Computers and screens off', 'Alarm on', 'Doors and shutters locked'];
export async function grow3Api(req, env, me, note, push, url, b) {
  const co = me.co, v = url.searchParams.get('v') || '', act = b.act || '';
  const need = async (f) => { if (!(await canGrow(env, me, f))) throw Object.assign(new Error('You do not have this page. Ask the admin.'), { st: 403 }); };
  const off = new Set(P(await kvGet(env, `co:${co}:branches`), []).filter((x) => x && x.on === false).map((x) => String(x.id))), brs = (await branches(env, co)).filter((x) => !off.has(x.id)), brN = (id) => (brs.find((x) => x.id === id) || {}).name || id || '';
  // 🌐 customer page + rate alerts (admin, inside the Queue page)
  if (v === 'bpage' || /^bp[A-Z]/.test(act)) {
    if (!me.admin) return J({ error: 'Admins only' }, 403);
    if (act === 'bpLink') { const old = await kvGet(env, `x:grow:bp:${co}`); if (old && b.renew) await kvDel(env, `x:grow:bpk:${old}`); if (!old || b.renew) { const t = rid(16); await kvSet(env, `x:grow:bpk:${t}`, JSON.stringify({ co })); await kvSet(env, `x:grow:bp:${co}`, t); } }
    if (act === 'bpCfg') { const o = {}; for (const x of brs) { const c = (b.cfg || {})[x.id] || {}; const map = S(c.map, 300); o[x.id] = { map: /^https:\/\//.test(map) ? map : '', hours: S(c.hours, 60), hide: !!c.hide }; } await kvSet(env, `x:grow:bpc:${co}`, JSON.stringify(o)); }
    const A = P(await kvGet(env, `x:grow:ra:${co}`), []), R = await ourRates(env, co), by = {};
    for (const a of A) { const o = (by[a.cur] = by[a.cur] || { cur: a.cur, wait: 0, hit: 0, targets: {} }); if (a.hit > 0) o.hit++; else if (!a.hit) { o.wait++; o.targets[a.v] = (o.targets[a.v] || 0) + 1; } }
    return J({ tok: await kvGet(env, `x:grow:bp:${co}`), cfg: P(await kvGet(env, `x:grow:bpc:${co}`), {}), branches: brs, rates: R.list, alerts: Object.values(by).map((o) => ({ ...o, targets: Object.entries(o.targets).map(([v, n]) => ({ v: +v, n })).sort((a, c) => c.n - a.n).slice(0, 6) })).sort((a, c) => c.wait - a.wait) }); }
  // 🔑 open & close
  if (v === 'oc' || /^oc[A-Z]/.test(act)) {
    await need('oc'); const ck = `x:grow:occ:${co}`, C = P(await kvGet(env, ck), null) || { open: DEF_OPEN, close: DEF_CLOSE, br: {} }; if (!C.br) C.br = {};
    if (act === 'ocCfg') { if (!me.admin) return J({ error: 'Admins only' }, 403); const L = (x) => (Array.isArray(x) ? x : []).map((s) => S(s, 80)).filter(Boolean).slice(0, 15);
      C.open = L(b.open).length ? L(b.open) : C.open; C.close = L(b.close).length ? L(b.close) : C.close; C.br = {};
      for (const x of brs) { const c = (b.br || {})[x.id] || {}; const o = hm(c.open) != null ? S(c.open, 5) : '', cl = hm(c.close) != null ? S(c.close, 5) : ''; if (o || cl) C.br[x.id] = { open: o, close: cl, off: (Array.isArray(c.off) ? c.off : []).map((n) => +n).filter((n) => n >= 0 && n <= 6) }; }
      await kvSet(env, ck, JSON.stringify(C)); }
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('d') || '') ? url.searchParams.get('d') : kwDay(), dk = `x:grow:oc:${co}:${day}`;
    if (act === 'ocAdd') { const br = S(b.br, 40), kind = b.kind === 'close' ? 'close' : 'open'; if (!brs.some((x) => x.id === br)) return J({ error: 'Choose the branch' }, 400);
      const items = (C[kind] || []).map((_, i) => (Array.isArray(b.items) && b.items[i] ? 1 : 0)), pics = (Array.isArray(b.pics) ? b.pics : []).filter(okImg).slice(0, 3); if (!pics.length) return J({ error: 'Add at least one photo' }, 400);
      const L = P(await kvGet(env, `x:grow:oc:${co}:${kwDay()}`), []), r = { id: rid(), br, kind, at: Date.now(), u: me.u, by: me.name, items, note: S(b.note, 400), pics: pics.length };
      for (let i = 0; i < pics.length; i++) await kvSet(env, `x:grow:oci:${co}:${r.id}:${i}`, pics[i]);
      L.unshift(r); await kvSet(env, `x:grow:oc:${co}:${kwDay()}`, JSON.stringify(L));
      const miss = items.filter((x) => !x).length, c = C.br[br] || {}, lim = hm(c[kind]), t = kwNow(), late = lim != null && t.getUTCHours() * 60 + t.getUTCMinutes() > lim + (kind === 'open' ? 15 : 30) ? Math.round(t.getUTCHours() * 60 + t.getUTCMinutes() - lim) : 0;
      if (miss || late) { try { await note(env, co, { t: `${kind === 'open' ? '🔑' : '🔒'} ${brN(br)} ${kind === 'open' ? 'opened' : 'closed'}${late ? ` ${late} min late` : ''}${miss ? ` · ${miss} item(s) not done` : ''}`, b: `${me.name}${r.note ? ' — ' + r.note : ''}`, k: 'oc', href: 'openclose.html' }); } catch (e) {} }
      return J({ ok: true, id: r.id }); }
    if (url.searchParams.get('pic')) { const [id, n] = String(url.searchParams.get('pic')).split('.'); return J({ img: await kvGet(env, `x:grow:oci:${co}:${S(id, 12)}:${+n || 0}`) }); }
    const L = P(await kvGet(env, dk), []), t = kwNow(), mins = t.getUTCHours() * 60 + t.getUTCMinutes(), isToday = day === kwDay(), dow = new Date(day + 'T12:00:00Z').getUTCDay();
    const board = brs.map((x) => { const c = C.br[x.id] || {}, off = (c.off || []).includes(dow), op = L.filter((y) => y.br === x.id && y.kind === 'open').pop(), cl = L.filter((y) => y.br === x.id && y.kind === 'close')[0];
      const late = (r, k) => { const lim = hm(c[k]); if (!r || lim == null) return 0; const m = new Date(r.at + 3 * 3600e3), mm = m.getUTCHours() * 60 + m.getUTCMinutes(); return Math.max(0, mm - lim); };
      const st = (k) => { const r = k === 'open' ? op : cl, lim = hm(c[k]); if (r) return late(r, k) > (k === 'open' ? 15 : 30) ? 'late' : 'ok'; if (off) return 'off'; if (lim == null) return 'none'; return isToday && mins < lim + (k === 'open' ? 15 : 30) ? 'wait' : 'missing'; };
      return { id: x.id, name: x.name, open: c.open || '', close: c.close || '', off, os: st('open'), cs: st('close'), oAt: op ? op.at : 0, cAt: cl ? cl.at : 0, oLate: late(op, 'open'), cLate: late(cl, 'close') }; });
    return J({ admin: me.admin, day, cfg: C, branches: brs, board, list: L.map((r) => ({ ...r, brN: brN(r.br), miss: r.items.filter((x) => !x).length })) }); }
  return J({ error: 'Unknown' }, 400);
}
