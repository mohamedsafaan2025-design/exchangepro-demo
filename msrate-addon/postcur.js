// 📣 Rate Posts — publishing one currency (or several) on Facebook / Instagram: several at once, at a set time, by itself when the rate changes, and a history per currency.
// The poster can only be drawn in a browser. So a post made for later keeps the picture drawn when it was made, and goes out at its time
// only if that currency's rate in the Rate list is still the same. If the rate moved, an admin's open system page draws it again with the new
// rate (same for the automatic posts); if no page draws it within 2 hours it is skipped and the admin is told — a wrong rate never goes out.
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
import { canSocial, socialPublish } from './social.js';

const P = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const TG = ['fbPost', 'fbStory', 'igPost', 'igStory'];
const H = 3600e3, MISS = 2 * H, GAP = H, CLAIM = 4 * 60e3;
const rid = () => { const a = new Uint8Array(10); crypto.getRandomValues(a); return [...a].map((x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join(''); };
const keyOf = (co) => `x:soc:pc:${co}`;
const stOf = async (env, co) => { const s = P(await kvGet(env, keyOf(co)), {}); return { jobs: s.jobs || [], auto: s.auto || {}, log: s.log || {} }; };
const stSave = (env, co, s) => kvPut(env, keyOf(co), JSON.stringify({ jobs: s.jobs.slice(-80), auto: s.auto, log: s.log }));
const okK = (k) => /^[A-Z]{3}(\|[^|]{1,30})?$/.test(String(k || ''));
const codes = (a) => (Array.isArray(a) ? a : []).map(String).filter(okK).slice(0, 10);
const toOf = (o) => { const t = {}; for (const k of TG) if (o && o[k]) t[k] = true; return t; };
const okMed = (m) => m && /^[a-z2-9]{24}$/.test(m.id || '') && m.kind === 'image' && m.ext === 'jpg';
const meds = (a) => (Array.isArray(a) ? a : []).filter(okMed).slice(0, 10).map((m) => ({ id: m.id, ct: 'image/jpeg', kind: 'image', ext: 'jpg', size: +m.size || 0 }));

// the same rate the Rate Posts page uses: for each currency the best "From" rate of its slabs (foreign currency for 1 KWD)
export async function bestRates(env, co) {
  const v = P(await kvGet(env, `co:${co}:ratelist`), {}), best = {};
  // ⏸ switched-off currencies and agent rows don't count (x:rl:off / x:rl:offt, same keys as the rate list page)
  const offC = new Set(P(await kvGet(env, `x:rl:off:${co}`), [])), offT = new Set(P(await kvGet(env, `x:rl:offt:${co}`), []));
  const tk = (cur, t) => cur + '|' + String(t.agent || '').trim().toUpperCase() + '|' + String(t.upTo || '').trim();
  for (const c of v.list || []) for (const t of c.tiers || []) { const r = parseFloat(t.from); if (!(r > 0) || offC.has(c.cur) || offT.has(tk(c.cur, t))) continue; const k = t.unit === 'k1000' ? 1000 / r : r; if (!(best[c.cur] >= k)) best[c.cur] = k; }
  for (const k in best) best[k] = +best[k].toFixed(6);
  return best;
}
// unchanged = every currency of the post (branch posters keep their own rate: nothing to compare) has the rate it was drawn with
const same = (job, R) => job.keys.every((k) => k.includes('|') || !(k in (job.rates || {})) || !(k in R) || Math.abs(R[k] - job.rates[k]) < 1e-6);

function addLog(s, keys, e) {
  for (const k of keys) { const L = s.log[k] || []; L.push({ ...e, r: e.rates ? e.rates[k] : undefined, rates: undefined }); s.log[k] = L.slice(-15); }
}
const resOf = (job) => { const o = {}; for (const k of TG) if (job.t && job.t[k]) o[k] = job.t[k].st === 'ok' ? 'ok' : job.t[k].st === 'err' ? String(job.t[k].err || 'error').slice(0, 120) : 'working'; return o; };

async function publish(env, co, s, job, origin, me) {
  try {
    const j = await socialPublish(env, co, { items: job.items, sItems: job.sItems, to: job.to, cap: job.cap, by: job.by, byU: job.byU, codes: job.keys, auto: job.auto }, origin);
    job.res = resOf(j); job.st = j.st === 'err' ? 'err' : 'done';
  } catch (e) { job.res = { error: String(e.message).slice(0, 160) }; job.st = 'err'; }
  job.done = Date.now();
  addLog(s, job.keys, { at: job.done, by: job.auto ? '🤖 Auto' : job.by, how: job.auto ? 'auto' : job.when ? 'sched' : job.keys.length > 1 ? 'multi' : 'now', rates: job.rates, res: job.res, ok: job.st === 'done' });
  if (job.auto) for (const k of job.keys) { const a = s.auto[k]; if (a) a.last = { r: (job.rates || {})[k], at: job.done }; }
  roll(s, job);
}
// 🔁 every day: the next one, same time tomorrow (drawn again only if the rate moved)
function roll(s, job) {
  if (job.rep !== 'day' || job.nx) return;
  let w = job.when + 864e5; while (w < Date.now() + 60e3) w += 864e5;
  const n = { ...job, id: rid(), at: Date.now(), when: w, st: 'sched', res: undefined, done: undefined, claim: undefined, tries: 0, nx: undefined, series: job.series || job.id };
  job.nx = n.id; s.jobs.push(n);
}

export async function postcurApi(req, env, me, url) {
  const co = me.co || '1001';
  if (!(await canSocial(env, me))) return J(url.searchParams.get('due') === '1' ? { stop: 1 } : { error: 'Only the admin, or users the admin adds to Social' }, url.searchParams.get('due') === '1' ? 200 : 403);
  const s = await stOf(env, co), now = Date.now(), who = me.name || me.u;
  if (req.method === 'GET') {
    if (url.searchParams.get('due') === '1') {
      // 🖌 a post whose rate moved: this open page draws it again (one page at a time)
      const j = s.jobs.find((x) => x.st === 'redraw' && (!x.claim || now - x.claim.at > CLAIM));
      if (!j) return J({ none: 1 });
      j.claim = { u: me.u, at: now }; await stSave(env, co, s);
      return J({ job: { id: j.id, keys: j.keys, cap: j.cap || '', to: j.to, auto: !!j.auto } });
    }
    return J({ log: s.log, auto: Object.fromEntries(Object.entries(s.auto).map(([k, a]) => [k, { to: a.to, by: a.by, last: a.last }])),
      jobs: s.jobs.filter((j) => j.st === 'sched' || j.st === 'redraw').map((j) => ({ id: j.id, keys: j.keys, when: j.when, rep: j.rep || null, st: j.st, by: j.by, auto: !!j.auto, to: j.to })) });
  }
  const b = await req.json().catch(() => ({}));
  const keys = codes(b.keys);
  if (b.act === 'log') {   // the one-tap publish of one currency goes through the system's own publishing: the page tells the result here
    if (!keys.length) return J({ error: 'No currency' }, 400);
    const res = {}; for (const x of (Array.isArray(b.res) ? b.res : []).slice(0, 6)) if (x && x.key) res[String(x.key).slice(0, 12)] = x.ok ? 'ok' : String(x.err || 'error').slice(0, 120);
    addLog(s, keys, { at: now, by: who, how: 'now', rates: b.rates || {}, res, ok: Object.values(res).every((v) => v === 'ok') });
    await stSave(env, co, s); return J({ ok: true, log: s.log });
  }
  if (b.act === 'now' || b.act === 'sched') {
    if (!keys.length) return J({ error: 'No currency' }, 400);
    const items = meds(b.items), sItems = meds(b.sItems), to = toOf(b.to);
    if (!items.length) return J({ error: 'Upload the pictures first' }, 400);
    if (!Object.keys(to).length) return J({ error: 'Pick where to publish' }, 400);
    const R = await bestRates(env, co), rates = {}; for (const k of keys) if (!k.includes('|') && k in R) rates[k] = R[k];
    const job = { id: rid(), at: now, by: who, byU: me.u, keys, items, sItems, to, cap: String(b.cap || '').slice(0, 2200), rates, st: 'sched', when: null };
    if (b.act === 'sched') {
      const w = +b.when; if (!(w > now + 60e3) || w > now + 28 * 864e5) return J({ error: 'Pick a time from now up to 4 weeks ahead' }, 400);
      job.when = w; if (b.rep === 'day') job.rep = 'day'; s.jobs.push(job); await stSave(env, co, s); return J({ ok: true, job: { id: job.id, when: w, rep: job.rep || null } });
    }
    s.jobs.push(job); await publish(env, co, s, job, url.origin, me); await stSave(env, co, s);
    return J({ ok: job.st === 'done', res: job.res, log: s.log });
  }
  if (b.act === 'cancel') {
    const j = s.jobs.find((x) => x.id === String(b.id || '')); if (!j || !['sched', 'redraw'].includes(j.st)) return J({ error: 'Not found' }, 404);
    j.st = 'cancel'; j.done = now; j.nx = 'x'; await stSave(env, co, s); return J({ ok: true });
  }
  if (b.act === 'auto') {   // 🤖 publish this currency by itself when its rate changes (at most once an hour)
    if (keys.length !== 1 || keys[0].includes('|')) return J({ error: 'Pick one currency' }, 400);
    const k = keys[0];
    if (!b.on) { delete s.auto[k]; s.jobs.forEach((j) => { if (j.auto && j.st === 'redraw' && j.keys[0] === k) { j.st = 'cancel'; j.done = now; } }); }
    else { const to = toOf(b.to); if (!Object.keys(to).length) return J({ error: 'Pick where to publish' }, 400); const R = await bestRates(env, co);
      s.auto[k] = { to, by: who, at: now, cap: String(b.cap || '').slice(0, 2200), last: (s.auto[k] && s.auto[k].last) || { r: R[k], at: 0 } }; }
    await stSave(env, co, s); return J({ ok: true });
  }
  if (b.act === 'done' || b.act === 'fail') {   // the open page drew it again
    const j = s.jobs.find((x) => x.id === String(b.id || '')); if (!j || j.st !== 'redraw' || !j.claim || j.claim.u !== me.u) return J({ error: 'Not yours any more' }, 409);
    if (b.act === 'fail') { j.claim = undefined; j.tries = (j.tries || 0) + 1; if (j.tries >= 3) { j.st = 'miss'; j.done = now; j.res = { error: String(b.err || 'could not draw').slice(0, 120) }; addLog(s, j.keys, { at: now, by: j.auto ? '🤖 Auto' : j.by, how: j.auto ? 'auto' : 'sched', res: j.res, ok: false }); roll(s, j); } await stSave(env, co, s); return J({ ok: true }); }
    const items = meds(b.items); if (!items.length) return J({ error: 'Upload the pictures first' }, 400);
    j.items = items; j.sItems = meds(b.sItems); const R = await bestRates(env, co); j.rates = {}; for (const k of j.keys) if (!k.includes('|') && k in R) j.rates[k] = R[k];
    await publish(env, co, s, j, url.origin, me); await stSave(env, co, s); return J({ ok: j.st === 'done', res: j.res });
  }
  return J({ error: 'Unknown action' }, 400);
}

// ⏱ each minute
export async function postcurTick(env, push) {
  const r = await env.DB.prepare("SELECT k FROM kv WHERE k >= 'x:soc:pc:' AND k < 'x:soc:pc:\uffff'").all().catch(() => ({ results: [] }));
  for (const { k } of r.results || []) {
    const co = k.slice('x:soc:pc:'.length), s = await stOf(env, co), now = Date.now(); let ch = false;
    const live = s.jobs.some((j) => j.st === 'sched' || j.st === 'redraw') || Object.keys(s.auto).length; if (!live) continue;
    const R = await bestRates(env, co);
    // 🤖 a watched rate moved (and the last automatic post of it is over an hour old): ask an open page to draw it
    for (const [c, a] of Object.entries(s.auto)) {
      if (!(c in R)) continue;
      if (!a.last || !(a.last.r > 0)) { a.last = { r: R[c], at: (a.last && a.last.at) || 0 }; ch = true; continue; }
      if (Math.abs(R[c] - a.last.r) < 1e-6 || now - (a.last.at || 0) < GAP) continue;
      if (s.jobs.some((j) => j.auto && j.keys[0] === c && j.st === 'redraw')) continue;
      s.jobs.push({ id: rid(), at: now, by: a.by, keys: [c], to: a.to, cap: a.cap || '', auto: 1, st: 'redraw', due: now, rates: {} }); ch = true;
    }
    for (const j of s.jobs) {
      if (j.st === 'sched' && j.when <= now) {
        ch = true;
        if (same(j, R)) await publish(env, co, s, j, null, null);
        else { j.st = 'redraw'; j.due = now; }   // the rate moved since the picture was drawn
      } else if (j.st === 'redraw' && now - (j.due || j.at) > MISS) {
        ch = true; j.st = 'miss'; j.done = now; j.res = { error: 'No admin page was open to draw it with the new rate' };
        addLog(s, j.keys, { at: now, by: j.auto ? '🤖 Auto' : j.by, how: j.auto ? 'auto' : 'sched', res: j.res, ok: false });
        if (j.auto) for (const c of j.keys) if (s.auto[c]) s.auto[c].last = { r: R[c], at: now };   // wait for the next change
        roll(s, j);
        if (push && push.note) { try { await push.note(env, co, { t: '📣 A currency post was not published', b: `${j.keys.join(', ').replace(/\|/g, ' · ')}: the rate changed and no system page was open to draw the new picture`, k: 'social', href: 'posts.html' }); await (push.push || (() => {}))(co); } catch (e) {} }
      }
    }
    if (ch) { s.jobs = s.jobs.filter((j) => ['sched', 'redraw'].includes(j.st) || now - (j.done || j.at) < 14 * 864e5); await stSave(env, co, s); }
  }
}
