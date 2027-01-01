// 📣 Social: upload a picture or a video once, publish it to the Facebook page (post / story) and Instagram (post or reel / story),
// now or at a set time. Admins (and the users the admin adds) only.
// kv (D1): x:soc:cfg:<co>  = { on, users: [u], by, at, origin }; the page, Instagram and key come from co:<co>:social:cfg and never leave the server
//          x:soc:jobs:<co> = [{ id, at, by, when, items: [media], media (= items[0]), cap, t: { fbPost, fbStory, igPost, igStory: { st, err, link, pid, mid, c, cs, ph, i, v, n, s } }, st }]
//            st: review (waits for the admin) · draft · sched · work · ok · part · err · cancel · rej
//          x:soc:tpl:<co>  = [{ id, name, txt }]  (caption templates)   x:soc:stat:<co> = last stats run (ms)
// media (KV binding MSRATE): sm:<id> → the file, kept until two days after its publish time; served publicly at /sm/<id>.<ext> so Meta can fetch it.
const P = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first())?.v ?? null;
import { binPut } from './tools.js';
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const G = 'https://graph.facebook.com/v21.0';
const MAX = 25 * 1024 * 1024;
const TG = ['fbPost', 'fbStory', 'igPost', 'igStory'];
const rid = (n = 24) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map((x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join(''); };
const ownOf = async (env, co) => P(await kvGet(env, `x:soc:cfg:${co}`), {});
// 🔗 the Facebook / Instagram link the system already has (co:<co>:social:cfg, used for the rate posts): the key stays on the server
const cfgOf = async (env, co) => { const o = await ownOf(env, co), m = P(await kvGet(env, `co:${co}:social:cfg`), {});
  return { ...o, on: o.on !== false, fbOn: o.fbOn !== false, igOn: o.igOn !== false, page: String(m.page || '').replace(/\D/g, ''), ig: String(m.igId || '').replace(/\D/g, ''), tok: m.pageToken || m.token || '', pageName: m.pageName || '', igName: m.igName || '' }; };
const jobsOf = async (env, co) => P(await kvGet(env, `x:soc:jobs:${co}`), []);
const jobsSave = (env, co, L) => kvPut(env, `x:soc:jobs:${co}`, L.slice(-300));
export const canSocial = async (env, me) => !!me && (me.admin || ((await ownOf(env, me.co || '1001')).users || []).includes(me.u));

async function graph(path, params, tok, method = 'POST') {
  const u = new URL(G + path); let init = { method };
  if (method === 'GET' || method === 'DELETE') { Object.entries({ ...params, access_token: tok }).forEach(([k, v]) => u.searchParams.set(k, v)); }
  else { const f = new URLSearchParams(); Object.entries({ ...params, access_token: tok }).forEach(([k, v]) => f.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))); init.body = f; }
  const r = await fetch(u, init), j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && (j.error.error_user_msg || j.error.message)) || 'Meta error ' + r.status);
  return j;
}

// one step for one target; returns the new target state. Videos on Instagram and Facebook stories take a few minutes: they come back here each minute.
async function stepOne(key, T, m, cap, cfg, mediaUrl, ex = {}) {
  const tok = cfg.tok, vid = m.kind === 'video';
  if (key === 'fbPost') {
    const j = vid ? await graph(`/${cfg.page}/videos`, { file_url: mediaUrl, description: cap }, tok) : await graph(`/${cfg.page}/photos`, { url: mediaUrl, caption: cap }, tok);
    const pid = vid ? j.id : j.post_id || j.id; return { st: 'ok', pid, link: vid ? `https://www.facebook.com/${cfg.page}/videos/${j.id}` : `https://www.facebook.com/${pid}`, n: T.n };
  }
  if (key === 'fbStory') {
    if (!vid) { const ph = await graph(`/${cfg.page}/photos`, { url: mediaUrl, published: 'false' }, tok); const j = await graph(`/${cfg.page}/photo_stories`, { photo_id: ph.id }, tok); return { st: 'ok', pid: j.post_id || '', link: j.post_id ? `https://www.facebook.com/${j.post_id}` : `https://www.facebook.com/${cfg.page}`, n: T.n }; }
    if (!T.v) { const s = await graph(`/${cfg.page}/video_stories`, { upload_phase: 'start' }, tok);
      const up = await fetch(s.upload_url, { method: 'POST', headers: { Authorization: 'OAuth ' + tok, file_url: mediaUrl } }); const uj = await up.json().catch(() => ({}));
      if (!up.ok || uj.error) throw new Error((uj.error && uj.error.message) || 'Facebook did not take the video');
      T.v = s.video_id; }
    const j = await graph(`/${cfg.page}/video_stories`, { upload_phase: 'finish', video_id: T.v }, tok);
    if (j.success === false) return { ...T, st: 'work' };
    return { st: 'ok', pid: j.post_id || '', link: j.post_id ? `https://www.facebook.com/${j.post_id}` : `https://www.facebook.com/${cfg.page}`, n: T.n };
  }
  // Instagram: make a container, wait until it is ready, then publish it
  if (!T.c) { const p = { caption: cap }; if (key === 'igStory') p.media_type = 'STORIES'; else if (vid) p.media_type = 'REELS';
    if (key === 'igStory') delete p.caption; if (vid) p.video_url = mediaUrl; else p.image_url = mediaUrl;
    if (vid && key === 'igPost') { if (ex.cover) p.cover_url = ex.cover; else if (ex.thumb > 0) p.thumb_offset = String(Math.round(ex.thumb)); }   // 🎞 the reel's cover
    const c = await graph(`/${cfg.ig}/media`, p, tok); T.c = c.id; }
  return igFinish(T, cfg);
}
async function igReady(id, tok) { const s = await graph(`/${id}`, { fields: 'status_code,status' }, tok, 'GET');
  if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram could not use the file' + (s.status ? ': ' + s.status : ''));
  return !s.status_code || s.status_code === 'FINISHED'; }
async function igFinish(T, cfg) {
  const tok = cfg.tok; if (!(await igReady(T.c, tok))) return { ...T, st: 'work' };
  const pub = await graph(`/${cfg.ig}/media_publish`, { creation_id: T.c }, tok);
  let link = ''; try { link = (await graph(`/${pub.id}`, { fields: 'permalink' }, tok, 'GET')).permalink || ''; } catch (e) {}
  return { st: 'ok', mid: pub.id, link: link || (cfg.igName ? `https://www.instagram.com/${cfg.igName}/` : ''), n: T.n };
}
async function step(key, T, job, cfg, urlOf) {
  const items = key.endsWith('Story') && job.sItems && job.sItems.length ? job.sItems : job.items && job.items.length ? job.items : [job.media], cap = (key.startsWith('fb') ? job.capFb : job.capIg) || job.cap || '';   // 📝 each platform can have its own text   // stories can have their own tall picture
  T.n = (T.n || 0) + 1;
  const ex = { cover: job.cover ? urlOf(job.cover) : '', thumb: +job.thumb || 0 };
  if (items.length === 1) return stepOne(key, T, items[0], cap, cfg, urlOf(items[0]), ex);
  // 🖼🖼 several files
  if (key === 'fbStory' || key === 'igStory') {   // stories: one after the other
    let i = T.i || 0, cur = { n: T.n, v: T.v, c: T.c }, r = null;
    while (i < items.length) { r = await stepOne(key, cur, items[i], cap, cfg, urlOf(items[i]));
      if (r.st !== 'ok') return { ...T, i, st: 'work', v: r.v, c: r.c };   // a video still processing: next minute
      i++; cur = { n: T.n }; }
    return { st: 'ok', link: r.link, pid: r.pid, mid: r.mid, n: T.n, cnt: items.length };
  }
  if (key === 'fbPost') {   // an album post: pictures only
    if (items.some((m) => m.kind === 'video')) throw new Error('A Facebook post with several files takes pictures only');
    const ph = T.ph || []; for (let i = ph.length; i < items.length; i++) ph.push((await graph(`/${cfg.page}/photos`, { url: urlOf(items[i]), published: 'false' }, cfg.tok)).id);
    const prm = { message: cap }; ph.forEach((id, i) => (prm[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })));
    const j = await graph(`/${cfg.page}/feed`, prm, cfg.tok); return { st: 'ok', pid: j.id, link: `https://www.facebook.com/${j.id}`, n: T.n, cnt: items.length };
  }
  // Instagram carousel: a container for each file, then one for the carousel
  if (!T.cs) T.cs = [];
  for (let i = T.cs.length; i < items.length; i++) { const m = items[i], p = { is_carousel_item: 'true' }; if (m.kind === 'video') { p.media_type = 'VIDEO'; p.video_url = urlOf(m); } else p.image_url = urlOf(m); T.cs.push((await graph(`/${cfg.ig}/media`, p, cfg.tok)).id); }
  if (!T.c) { for (const id of T.cs) if (!(await igReady(id, cfg.tok))) return { ...T, st: 'work' };
    T.c = (await graph(`/${cfg.ig}/media`, { media_type: 'CAROUSEL', children: T.cs.join(','), caption: cap }, cfg.tok)).id; }
  const r = await igFinish(T, cfg); return r.st === 'ok' ? { ...r, cnt: items.length } : r;
}

// 📊 likes, comments, shares and reach of a published post (what Meta lets the page key read; the rest is left out)
async function statsOf(key, T, cfg) {
  const s = {};
  if (key === 'fbPost' && T.pid) { try { const j = await graph(`/${T.pid}`, { fields: 'reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares' }, cfg.tok, 'GET');
      s.l = (j.reactions && j.reactions.summary && j.reactions.summary.total_count) || 0; s.c = (j.comments && j.comments.summary && j.comments.summary.total_count) || 0; s.sh = (j.shares && j.shares.count) || 0; } catch (e) { s.e = 1; }
    try { const j = await graph(`/${T.pid}/insights`, { metric: 'post_impressions_unique' }, cfg.tok, 'GET'); const v = j.data && j.data[0] && j.data[0].values && j.data[0].values[0]; if (v) s.r = v.value || 0; } catch (e) {} }
  if (key === 'igPost' && T.mid) { try { const j = await graph(`/${T.mid}`, { fields: 'like_count,comments_count' }, cfg.tok, 'GET'); s.l = j.like_count || 0; s.c = j.comments_count || 0; } catch (e) { s.e = 1; }
    try { const j = await graph(`/${T.mid}/insights`, { metric: 'reach' }, cfg.tok, 'GET'); const v = j.data && j.data[0] && j.data[0].values && j.data[0].values[0]; if (v) s.r = v.value || 0; } catch (e) {} }
  return Object.keys(s).length && !(s.e && Object.keys(s).length === 1) ? { ...s, at: Date.now() } : null;
}
async function statsRun(env, co, cfg, L, max = 20) {
  let n = 0; for (const j of [...L].reverse()) { if (n >= max) break; if (!['ok', 'part', 'work'].includes(j.st) || Date.now() - (j.done || j.at) > 14 * 864e5) continue;
    for (const k of ['fbPost', 'igPost']) { const T = j.t[k]; if (T && T.st === 'ok') { const s = await statsOf(k, T, cfg); if (s) T.s = s; n++; } } }
  return n;
}

async function runJob(env, co, job, cfg, origin) {
  const base = origin || cfg.origin || '', urlOf = (m) => `${base}/sm/${m.id}.${m.ext}`;
  for (const k of TG) { const T = job.t[k]; if (!T || T.st === 'ok' || T.st === 'err') continue;
    if ((k.startsWith('fb') && cfg.fbOn === false) || (k.startsWith('ig') && cfg.igOn === false)) continue;   // that account is OFF: it waits
    try { job.t[k] = await step(k, { ...T }, job, cfg, urlOf);
      // 💬 the first comment, under the post as soon as it is out
      const N = job.t[k]; if (job.fc && N.st === 'ok' && !N.fc && (k === 'fbPost' || k === 'igPost')) { try { await graph(k === 'fbPost' ? `/${N.pid}/comments` : `/${N.mid}/comments`, { message: job.fc }, cfg.tok); N.fc = 'ok'; } catch (e) { N.fc = String(e.message).slice(0, 160); } } }
    catch (e) { const n = (T.n || 0) + 1; job.t[k] = n >= 3 || !/temporar|try again|timeout|rate limit|unexpected/i.test(e.message) ? { ...T, st: 'err', err: String(e.message).slice(0, 300), n } : { ...T, st: 'work', n, last: String(e.message).slice(0, 200) }; }
    if (job.t[k].st === 'work' && (job.t[k].n || 0) > 25) job.t[k] = { ...job.t[k], st: 'err', err: 'Meta took too long to process the file' };
  }
  const S = TG.filter((k) => job.t[k]).map((k) => job.t[k].st);
  job.st = S.every((s) => s === 'ok') ? 'ok' : S.some((s) => s === 'wait' || s === 'work') ? 'work' : S.some((s) => s === 'ok') ? 'part' : 'err';
  job.done = job.st === 'work' ? undefined : Date.now();
  return job;
}

export async function socialMedia(env, id) {
  if (!env.MSRATE || !/^[a-z2-9]{24}$/.test(id)) return new Response('Not found', { status: 404 });
  const o = await env.MSRATE.getWithMetadata('sm:' + id, { type: 'stream' });
  if (!o || !o.value) return new Response('Not found', { status: 404 });
  return new Response(o.value, { headers: { 'Content-Type': (o.metadata && o.metadata.ct) || 'application/octet-stream', 'Cache-Control': 'public, max-age=3600', 'X-Robots-Tag': 'noindex' } });
}

// 🤖 the site's free Cloudflare AI (same as Finance), with a daily cap
const TEXT = ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/mistralai/mistral-small-3.1-24b-instruct'];
const outText = (r) => { const x = r && (r.response ?? r.result?.response ?? r.choices?.[0]?.message?.content); return typeof x === 'string' ? x : x ? JSON.stringify(x) : ''; };
async function aiRun(env, input) { if (!env.AI || !env.AI.run) throw new Error('AI is not available on this site');
  const errs = []; for (const m of TEXT) { try { const s = outText(await env.AI.run(m, input)).trim(); if (s) return s; errs.push('empty'); } catch (e) { errs.push(String(e && e.message || e).slice(0, 80)); } }
  throw new Error('AI failed — ' + errs.join(' · ')); }
const kwDay = (ms = Date.now()) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
// size of a JPEG (to tell the 4:5 rate picture from the 9:16 one)
function jpegSize(u8) { let i = 2; while (i < u8.length - 9) { if (u8[i] !== 0xff) { i++; continue; } const mk = u8[i + 1], len = (u8[i + 2] << 8) | u8[i + 3];
    if (mk >= 0xc0 && mk <= 0xc3) return { h: (u8[i + 5] << 8) | u8[i + 6], w: (u8[i + 7] << 8) | u8[i + 8] }; i += 2 + len; } return null; }
const b64u8 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
// the newest rate pictures, put in the file store so Meta can fetch them: { post, story }
async function ratesMedia(env, ttl = 2 * 86400) {
  const r = await env.DB.prepare("SELECT v FROM kv WHERE k LIKE 'soc:img:%' ORDER BY rowid DESC LIMIT 2").all().catch(() => ({ results: [] }));
  const L = []; for (const x of r.results || []) { const m = /^data:image\/jpeg;base64,(.+)$/.exec(x.v || ''); if (!m) continue; const u8 = b64u8(m[1]), sz = jpegSize(u8) || { w: 1, h: 1 }, id = rid();
    await env.MSRATE.put('sm:' + id, u8, { expirationTtl: ttl, metadata: { ct: 'image/jpeg' } }); L.push({ id, ct: 'image/jpeg', kind: 'image', ext: 'jpg', size: u8.length, w: sz.w, h: sz.h }); }
  if (!L.length) return null; L.sort((a, b) => b.w / b.h - a.w / a.h);
  return { post: L[0], story: L.length > 1 && L[1].w / L[1].h < L[0].w / L[0].h - 0.05 ? L[1] : null };
}
// 🔁 keep a file alive for the next run of a repeating post
async function keepMedia(env, m, ttl) { try { const o = await env.MSRATE.get('sm:' + m.id, { type: 'arrayBuffer' }); if (o) await env.MSRATE.put('sm:' + m.id, o, { expirationTtl: ttl, metadata: { ct: m.ct } }); } catch (e) {} }
async function nextOf(env, j) {
  const step = j.rep === 'week' ? 7 * 864e5 : 864e5; let w = (j.when || j.at) + step; while (w < Date.now() + 60e3) w += step;
  const n = { id: rid(10), at: Date.now(), by: j.by, byU: j.byU, when: w, items: j.items, media: j.media, ...(j.sItems ? { sItems: j.sItems } : {}), cap: j.cap, fc: j.fc || '', rep: j.rep, live: j.live || false, series: j.series || j.id,
    t: Object.fromEntries(Object.keys(j.t).map((k) => [k, { st: 'wait' }])), st: 'sched', ok: j.ok };
  if (!n.live) { const ttl = Math.ceil((w - Date.now()) / 1000) + 2 * 86400; for (const m of [...n.items, ...(n.sItems || [])]) await keepMedia(env, m, ttl); }
  return n;
}
// 📅 occasions in Kuwait (Hijri ones are the expected dates: they can move a day with the moon sighting)
export const OCC = [
  ['newyear', '01-01', 'New Year', 'رأس السنة الميلادية'], ['national', '02-25', 'Kuwait National Day', 'العيد الوطني'], ['liberation', '02-26', 'Liberation Day', 'يوم التحرير'],
  ['isra27', '2027-01-05', 'Isra and Miraj', 'الإسراء والمعراج'], ['ramadan27', '2027-02-08', 'Ramadan', 'رمضان'], ['fitr27', '2027-03-10', 'Eid al-Fitr', 'عيد الفطر'], ['adha27', '2027-05-16', 'Eid al-Adha', 'عيد الأضحى'],
  ['hijri27', '2027-06-06', 'Islamic New Year', 'رأس السنة الهجرية'], ['mawlid27', '2027-08-15', 'Prophet’s Birthday', 'المولد النبوي'], ['isra28', '2027-12-25', 'Isra and Miraj', 'الإسراء والمعراج'],
  ['ramadan28', '2028-01-28', 'Ramadan', 'رمضان'], ['fitr28', '2028-02-26', 'Eid al-Fitr', 'عيد الفطر'], ['adha28', '2028-05-05', 'Eid al-Adha', 'عيد الأضحى'], ['hijri28', '2028-05-25', 'Islamic New Year', 'رأس السنة الهجرية'], ['mawlid28', '2028-08-03', 'Prophet’s Birthday', 'المولد النبوي']];
export function occNext(now = Date.now(), days = 45) { const today = kwDay(now), y = +today.slice(0, 4), L = [];
  for (const [id, d, en, ar] of OCC) { const ds = d.length === 5 ? [`${y}-${d}`, `${y + 1}-${d}`] : [d]; for (const x of ds) { const n = Math.round((Date.parse(x) - Date.parse(today)) / 864e5); if (n >= 0 && n <= days) L.push({ id: id + (d.length === 5 ? x.slice(0, 4) : ''), d: x, en, ar, n, moon: d.length !== 5 }); } }
  return L.sort((a, b) => a.n - b.n); }
// 🧾 who did what (admin only): x:soc:log:<co> = [{ at, by, a, x }]
async function logAct(env, co, me, a, x = '') { try { const k = `x:soc:log:${co}`, L = P(await kvGet(env, k), []); L.push({ at: Date.now(), by: (me && (me.name || me.u)) || 'System', a, x: String(x || '').slice(0, 160) }); await kvPut(env, k, L.slice(-400)); } catch (e) {} }
// today's retail rates: units of each currency for 1 KWD (same as the rate posts)
async function retailRates(env, co) { const v = P(await kvGet(env, `co:${co}:posts:rates`), {}), R = {};
  for (const r of v.list || []) { const pk = parseFloat(r.perKwd), k = parseFloat(r.per1000), x = pk > 0 ? pk : k > 0 ? 1000 / k : 0; if (r.cur && x > 0) R[String(r.cur).toUpperCase()] = +x.toFixed(4); } return R; }
// 💱 a rate moved more than the limit: get a rate post ready, waiting for the admin's approval
async function autoRates(env, co, cfg, push) {
  const A = cfg.auto || {}; if (!A.on) return;
  const R = await retailRates(env, co), bk = `x:soc:rbase:${co}`, B = P(await kvGet(env, bk), null), curs = (A.curs && A.curs.length ? A.curs : Object.keys(R)).filter((c) => R[c]);
  if (!curs.length) return; if (!B || !B.R) { await kvPut(env, bk, { R, at: Date.now() }); return; }
  const lim = Math.max(0.05, +A.pct || 0.5), ch = curs.filter((c) => B.R[c] > 0).map((c) => ({ c, a: B.R[c], b: R[c], p: ((R[c] - B.R[c]) / B.R[c]) * 100 })).filter((x) => Math.abs(x.p) >= lim);
  if (!ch.length) return;
  await kvPut(env, bk, { R, at: Date.now() });
  const rm = await ratesMedia(env, 30 * 86400); if (!rm) return;
  const m = P(await kvGet(env, `co:${co}:social:cfg`), {}), cap = [m.capAr, m.capEn].filter(Boolean).join('\n\n') + (m.tags ? '\n\n' + m.tags : '');
  const to = A.to && Object.values(A.to).some(Boolean) ? A.to : { fbPost: 1, fbStory: 1, igPost: 1, igStory: 1 }, tt = {}; for (const k of TG) if (to[k]) tt[k] = { st: 'wait' };
  const note = ch.slice(0, 6).map((x) => `${x.c} ${x.a} → ${x.b} (${x.p > 0 ? '+' : ''}${x.p.toFixed(2)}%)`).join(' · ');
  const L = await jobsOf(env, co), old = L.find((j) => j.auto && j.st === 'review');
  if (old) { old.items = [rm.post]; old.media = rm.post; if (rm.story) old.sItems = [rm.story]; old.note = note; old.at = Date.now(); }
  else L.push({ id: rid(10), at: Date.now(), by: 'System', byU: '', when: null, auto: 1, note, items: [rm.post], media: rm.post, ...(rm.story ? { sItems: [rm.story] } : {}), fc: '', cap: cap.trim().slice(0, 2200), t: tt, st: 'review' });
  await jobsSave(env, co, L); await logAct(env, co, null, 'Rate post ready', note);
  if (push && push.note) { try { await push.note(env, co, { t: '💱 Rates changed: a rate post is waiting', b: note.slice(0, 140), k: 'social', href: 'social.html' }); if (push.push) await push.push(co); } catch (e) {} }
}
// 💬 new comments on the posts of the last 7 days (every 15 minutes): kept until answered or dismissed
async function watchComments(env, co, cfg, push) {
  const sk = `x:soc:cseen:${co}`, nk = `x:soc:cnew:${co}`, S = P(await kvGet(env, sk), {}), N = P(await kvGet(env, nk), []), L = await jobsOf(env, co), now = Date.now(), fresh = [];
  const posts = []; for (const j of L) { if (now - (j.done || j.when || j.at) > 7 * 864e5) continue; for (const k of ['fbPost', 'igPost']) { const T = j.t[k]; if (T && T.st === 'ok' && (k === 'fbPost' ? T.pid : T.mid)) posts.push({ j, k, oid: k === 'fbPost' ? T.pid : T.mid }); } }
  for (const x of posts.slice(-12)) { const fb = x.k === 'fbPost', key = x.oid; let r;
    try { r = fb ? await graph(`/${x.oid}/comments`, { fields: 'id,message,from{id,name},created_time', limit: '25', order: 'reverse_chronological' }, cfg.tok, 'GET') : await graph(`/${x.oid}/comments`, { fields: 'id,text,username,timestamp', limit: '25' }, cfg.tok, 'GET'); } catch (e) { continue; }
    const first = !S[key], seen = new Set(S[key] || []);
    for (const c of r.data || []) { if (seen.has(c.id)) continue; seen.add(c.id); if (first) continue;   // the first look only learns what is there
      const mine = fb ? c.from && c.from.id === cfg.page : c.username && cfg.igName && c.username === cfg.igName; if (mine) continue;
      fresh.push({ id: x.j.id, k: x.k, cid: c.id, who: fb ? (c.from && c.from.name) || '—' : c.username || '—', txt: String((fb ? c.message : c.text) || '').slice(0, 300), at: Date.parse(fb ? c.created_time : c.timestamp) || now, cap: (x.j.cap || '').slice(0, 60) }); }
    S[key] = [...seen].slice(-200); }
  for (const k of Object.keys(S)) if (!posts.some((x) => x.oid === k)) delete S[k];
  await kvPut(env, sk, S); if (!fresh.length) return;
  await kvPut(env, nk, [...N, ...fresh].slice(-100));
  if (push && push.note) { try { await push.note(env, co, { t: `💬 ${fresh.length} new comment${fresh.length > 1 ? 's' : ''} on Facebook / Instagram`, b: fresh.slice(0, 3).map((c) => `${c.who}: ${c.txt.slice(0, 50)}`).join(' · '), k: 'social', href: 'social.html?cm=1' }); } catch (e) {} }
}
// ♻ nothing went out for 7 days and nothing is coming in the next day: post an evergreen one again (once a day at most, after 10:00 Kuwait)
async function evergreen(env, co, cfg) {
  const now = Date.now(), kt = new Date(now + 3 * 3600e3), dk = `x:soc:evd:${co}`; if (kt.getUTCHours() < 10 || (await kvGet(env, dk)) === kwDay(now)) return;
  const L = await jobsOf(env, co), E = L.filter((j) => j.ever && !j.everOf); if (!E.length) return;
  const last = L.reduce((a, j) => Math.max(a, ['ok', 'part'].includes(j.st) ? j.done || j.when || j.at : 0), 0), soon = L.some((j) => ['sched', 'work', 'review'].includes(j.st) && (!j.when || j.when < now + 864e5));
  await kvPut(env, dk, kwDay(now)); if (now - last < 7 * 864e5 || soon) return;
  const pick = E.sort((a, b) => (a.lastEver || 0) - (b.lastEver || 0))[0]; pick.lastEver = now;
  for (const m of [...(pick.items || [pick.media]), ...(pick.sItems || [])]) await keepMedia(env, m, 400 * 86400);
  const tk = Object.keys(pick.t), n = { id: rid(10), at: now, by: 'System', byU: '', when: null, everOf: pick.id, items: pick.items, media: pick.media, ...(pick.sItems ? { sItems: pick.sItems } : {}), cap: pick.cap, ...(pick.capFb ? { capFb: pick.capFb } : {}), ...(pick.capIg ? { capIg: pick.capIg } : {}), fc: pick.fc || '',
    t: Object.fromEntries(tk.map((k) => [k, { st: 'wait' }])), st: 'work', ok: { by: '♻ Evergreen', at: now } };
  L.push(n); await jobsSave(env, co, L); await logAct(env, co, null, 'Evergreen posted again', (pick.cap || '').slice(0, 80));
}
// 🔗 the public link page (Instagram bio): /bio, and today's rate picture at /bio/rates.jpg
export async function socialBio(env, url) {
  const co = '1001', bio = P(await kvGet(env, `x:soc:bio:${co}`), null), H = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=120' };
  if (url.pathname === '/bio/rates.jpg') {
    if (!bio || !bio.on || !bio.rates) return new Response('Not found', { status: 404 });
    const r = await env.DB.prepare("SELECT v FROM kv WHERE k LIKE 'soc:img:%' ORDER BY rowid DESC LIMIT 2").all().catch(() => ({ results: [] }));
    let best = null; for (const x of r.results || []) { const m = /^data:image\/jpeg;base64,(.+)$/.exec(x.v || ''); if (!m) continue; const u8 = b64u8(m[1]), sz = jpegSize(u8) || { w: 1, h: 1 }; if (!best || sz.w / sz.h > best.r) best = { u8, r: sz.w / sz.h }; }
    return best ? new Response(best.u8, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=300' } }) : new Response('Not found', { status: 404 });
  }
  if (!bio || !bio.on) return new Response('<!doctype html><meta charset="utf-8"><title>—</title><p style="font-family:sans-serif;text-align:center;margin-top:20vh">This page is not open.</p>', { status: 404, headers: H });
  const e = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const m = P(await kvGet(env, `co:${co}:social:cfg`), {}), name = bio.title || m.pageName || 'KIECO';
  const btn = (u, t, cl = '') => `<a class="b ${cl}" href="${e(u)}" target="_blank" rel="noopener">${e(t)}</a>`;
  const html = `<!doctype html><html lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(name)}</title><meta name="robots" content="noindex">
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;font-family:Cairo,Tahoma,Arial,sans-serif;background:linear-gradient(160deg,#0c1d55,#1d3a9a);color:#fff;display:flex;justify-content:center;padding:34px 16px}
.w{width:100%;max-width:440px;text-align:center}.lg{width:86px;height:86px;border-radius:24px;background:#fff;display:grid;place-items:center;margin:0 auto 12px;overflow:hidden}.lg img{width:78%}h1{margin:0;font-size:24px}p{margin:6px 0 20px;opacity:.85;font-size:14px;line-height:1.6}
.b{display:block;background:#fff;color:#0c1d55;text-decoration:none;font-weight:800;border-radius:16px;padding:15px 12px;margin:10px 0;font-size:15.5px;box-shadow:0 8px 22px rgba(0,0,0,.18)}.b.wa{background:#25d366;color:#fff}.b:active{transform:scale(.98)}
.rt{margin:18px 0 6px;border-radius:18px;overflow:hidden;box-shadow:0 10px 28px rgba(0,0,0,.3)}.rt img{width:100%;display:block}small{display:block;margin-top:22px;opacity:.55;font-size:11.5px}</style></head>
<body><div class="w"><div class="lg"><img src="/ms-logo.png" alt=""></div><h1>${e(name)}</h1>${bio.sub ? `<p>${e(bio.sub)}</p>` : '<p></p>'}
${bio.wa ? btn(`https://wa.me/${bio.wa}`, '💬 WhatsApp', 'wa') : ''}${(bio.links || []).map((l) => btn(l.u, l.t)).join('')}
${bio.rates ? `<div class="rt"><img src="/bio/rates.jpg" alt="Today's rates" loading="lazy" onerror="this.parentNode.remove()"></div>` : ''}
${m.pageName || m.igName ? `<small>${m.page ? `<a style="color:#fff" href="https://www.facebook.com/${e(String(m.page).replace(/\D/g, ''))}" target="_blank" rel="noopener">Facebook</a>` : ''}${m.page && m.igName ? ' · ' : ''}${m.igName ? `<a style="color:#fff" href="https://www.instagram.com/${e(m.igName)}/" target="_blank" rel="noopener">Instagram</a>` : ''}</small>` : ''}</div></body></html>`;
  return new Response(html, { headers: { ...H, 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" } });
}
const tplOf = async (env, co) => P(await kvGet(env, `x:soc:tpl:${co}`), []);
const okMedia = (m) => m && /^[a-z2-9]{24}$/.test(m.id || '') && ['image', 'video'].includes(m.kind) && ['jpg', 'mp4', 'mov'].includes(m.ext);
const cleanMedia = (m) => ({ id: m.id, ct: m.ct, kind: m.kind, ext: m.ext, size: +m.size || 0, w: +m.w || 0, h: +m.h || 0 });
// 📊 the week's numbers: posts that went out, likes, comments, shares, reach, the best post, and the week before
async function weekOf(env, co, end) {
  const L = await jobsOf(env, co), sumOf = (a, b) => { const S = { posts: 0, stories: 0, l: 0, c: 0, sh: 0, r: 0, best: null };
    for (const j of L) { const at = j.done || j.when || j.at; if (at < a || at >= b) continue; let sc = 0, any = false;
      for (const [k, T] of Object.entries(j.t)) { if (T.st !== 'ok') continue; any = true; if (k.endsWith('Story')) S.stories += T.cnt || 1; else { S.posts++; const s = T.s || {}; S.l += s.l || 0; S.c += s.c || 0; S.sh += s.sh || 0; S.r += s.r || 0; sc += (s.l || 0) + 2 * (s.c || 0) + 3 * (s.sh || 0); } }
      if (any && (!S.best || sc > S.best.sc)) S.best = { sc, id: j.id, cap: (j.cap || '').slice(0, 140), at, img: j.media && j.media.kind === 'image' ? `/sm/${j.media.id}.${j.media.ext}` : '', l: Object.values(j.t).reduce((x, T) => x + ((T.s && T.s.l) || 0), 0), c: Object.values(j.t).reduce((x, T) => x + ((T.s && T.s.c) || 0), 0) }; }
    return S; };
  const a = end - 7 * 864e5; return { from: a, to: end, now: sumOf(a, end), prev: sumOf(a - 7 * 864e5, a) };
}
export async function socialApi(req, env, me, url, push) {
  const co = me.co || '1001';
  if (!(await canSocial(env, me))) return J({ error: 'Only the admin, or users the admin adds, can use Social' }, 403);
  const cfg = await cfgOf(env, co);
  if (req.method === 'GET') {
    if (url.searchParams.get('rates') === '1') {
      // 🖼 the newest rate pictures the system made (post 4:5 and story 9:16), and when the rate posts were last published
      const r = await env.DB.prepare("SELECT v FROM kv WHERE k LIKE 'soc:img:%' ORDER BY rowid DESC LIMIT 2").all().catch(() => ({ results: [] }));
      const lg = P(await kvGet(env, `co:${co}:social:log`), []), last = lg.length ? lg[lg.length - 1].at : null;
      return J({ imgs: (r.results || []).map((x) => x.v).filter((v) => /^data:image\/(jpeg|png);base64,/.test(v || '')), at: last });
    }
    if (url.searchParams.get('logo') === '1') { const s = P(await kvGet(env, `co:${co}:posts:state`), {}); return J({ logo: /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(s.logo || '') ? s.logo : '' }); }
    if (url.searchParams.get('log') === '1') { if (!me.admin) return J({ error: 'Only the admin' }, 403); return J({ log: P(await kvGet(env, `x:soc:log:${co}`), []).slice(-300).reverse() }); }
    if (url.searchParams.get('week') === '1') return J(await weekOf(env, co, +url.searchParams.get('end') || Date.now()));
    const jobs = (await jobsOf(env, co)).slice(-300).reverse();
    const m = P(await kvGet(env, `co:${co}:social:cfg`), {}), tpls = await tplOf(env, co);
    const rateTpl = [m.capAr, m.capEn].filter(Boolean).join('\n\n') + (m.tags ? '\n\n' + m.tags : '');
    return J({ cfg: { page: !!cfg.page, ig: !!cfg.ig, pageName: cfg.pageName, igName: cfg.igName, hasTok: !!cfg.tok, on: cfg.on, fbOn: cfg.fbOn, igOn: cfg.igOn, onBy: cfg.by || '', onAt: cfg.at || null },
      me: me.u, tags: P(await kvGet(env, `x:soc:tags:${co}`), []), bio: P(await kvGet(env, `x:soc:bio:${co}`), null), cnew: me.admin ? P(await kvGet(env, `x:soc:cnew:${co}`), []) : [], slots: (await ownOf(env, co)).slots || [], occ: occNext(), qrs: P(await kvGet(env, `x:soc:qr:${co}`), []), auto: (await ownOf(env, co)).auto || null, curs: me.admin ? Object.keys(await retailRates(env, co)) : [], jobs, tpls: rateTpl.trim() ? [{ id: 'rates', name: 'Rate posts', txt: rateTpl.trim(), fixed: 1 }, ...tpls] : tpls, admin: !!me.admin, now: Date.now() });
  }
  if (url.searchParams.get('up') === '1') {
    // ⬆ the file itself (raw body); the page sends pictures already turned into JPEG
    if (!env.MSRATE) return J({ error: 'No file storage' }, 500);
    const ct = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase(), ok = { 'image/jpeg': 'jpg', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
    if (!ok[ct]) return J({ error: 'Use a JPG picture or an MP4 / MOV video' }, 400);
    const n = +(req.headers.get('Content-Length') || 0); if (n > MAX) return J({ error: 'The file is over 25 MB' }, 413);
    const buf = await req.arrayBuffer(); if (!buf.byteLength) return J({ error: 'Empty file' }, 400); if (buf.byteLength > MAX) return J({ error: 'The file is over 25 MB' }, 413);
    const id = rid(), when = Math.max(Date.now(), +url.searchParams.get('when') || 0), ttl = 30 * 86400;   // 📚 kept 30 days: the library can post them again
    await env.MSRATE.put('sm:' + id, buf, { expirationTtl: ttl, metadata: { ct } });
    return J({ ok: true, media: { id, ct, kind: ct.startsWith('video') ? 'video' : 'image', ext: ok[ct], size: buf.byteLength }, url: `${url.origin}/sm/${id}.${ok[ct]}` });
  }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'onoff') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const o = await ownOf(env, co), f = b.which === 'fb' ? 'fbOn' : b.which === 'ig' ? 'igOn' : 'on';
    await kvPut(env, `x:soc:cfg:${co}`, { ...o, [f]: !!b.on, by: me.name || me.u, at: Date.now(), origin: url.origin });
    await logAct(env, co, me, `${f === 'on' ? 'Social' : f === 'fbOn' ? 'Facebook' : 'Instagram'} ${b.on ? 'ON' : 'OFF'}`); return J({ ok: true, which: f, on: !!b.on });
  }
  if (b.act === 'post') {
    const items = (Array.isArray(b.items) && b.items.length ? b.items : [b.media]).slice(0, 10);
    if (!items.every(okMedia)) return J({ error: 'Upload the file first' }, 400);
    const t = {}; for (const k of TG) if (b.to && b.to[k]) t[k] = { st: 'wait' };
    if (!Object.keys(t).length) return J({ error: 'Pick where to publish' }, 400);
    if (t.fbPost && items.length > 1 && items.some((x) => x.kind === 'video')) return J({ error: 'A Facebook post with several files takes pictures only. Take Facebook post off, or remove the videos' }, 400);
    const review = !me.admin, draft = !!b.draft && me.admin;
    if (!review && !draft) {
      if ((t.fbPost || t.fbStory) && !cfg.fbOn) return J({ error: 'Facebook is OFF' }, 400);
      if ((t.igPost || t.igStory) && !cfg.igOn) return J({ error: 'Instagram is OFF' }, 400);
      if ((t.fbPost || t.fbStory) && !cfg.page) return J({ error: 'The Facebook page is not linked' }, 400);
      if ((t.igPost || t.igStory) && !cfg.ig) return J({ error: 'The Instagram account is not linked' }, 400);
      if (!cfg.on) return J({ error: 'Social is closed. Press OPEN first' }, 400);
      if (!cfg.tok) return J({ error: 'The Facebook / Instagram link is not set' }, 400);
    }
    const when = +b.when > Date.now() + 60e3 ? Math.min(+b.when, Date.now() + 28 * 864e5) : 0, its = items.map(cleanMedia);
    const sIts = Array.isArray(b.sItems) && b.sItems.length && b.sItems.slice(0, 10).every(okMedia) ? b.sItems.slice(0, 10).map(cleanMedia) : null;
    const rep = ['day', 'week'].includes(b.rep) && when ? b.rep : null, live = !!(rep && b.live), cover = b.cover && okMedia(b.cover) && b.cover.kind === 'image' ? cleanMedia(b.cover) : null;
    const job = { id: rid(10), at: Date.now(), by: me.name || me.u, byU: me.u, when: when || null, items: its, media: its[0], ...(sIts ? { sItems: sIts } : {}), ...(rep ? { rep, live } : {}), ...(cover ? { cover } : {}), ...(+b.thumb > 0 ? { thumb: Math.round(+b.thumb) } : {}), fc: String(b.fc || '').slice(0, 500), ...(String(b.capFb || '').trim() ? { capFb: String(b.capFb).slice(0, 2200) } : {}), ...(String(b.capIg || '').trim() ? { capIg: String(b.capIg).slice(0, 2200) } : {}), cap: String(b.cap || '').slice(0, 2200), t, st: review ? 'review' : draft ? 'draft' : when ? 'sched' : 'work' };
    if (job.st === 'work') await runJob(env, co, job, cfg, url.origin);
    const L = await jobsOf(env, co); L.push(job); await jobsSave(env, co, L);
    await logAct(env, co, me, job.st === 'review' ? 'Sent for approval' : job.st === 'draft' ? 'Saved draft' : job.st === 'sched' ? 'Scheduled' : 'Published', (job.cap || '').slice(0, 80) + (rep ? ` · 🔁 ${rep}` : ''));
    if (review && push) { try { await push.note(env, co, { t: '📣 Social post waiting for your approval', b: `${job.by}: ${job.cap.slice(0, 80) || (its.length + ' file' + (its.length > 1 ? 's' : ''))}`, k: 'social', href: 'social.html' }); await push.push(co); } catch (e) {} }
    return J({ ok: true, job });
  }
  if (b.act === 'approve' || b.act === 'reject' || b.act === 'move' || b.act === 'del' || b.act === 'stats') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j && b.act !== 'stats') return J({ error: 'Not found' }, 404);
    if (b.act === 'approve') {
      if (!['review', 'draft'].includes(j.st)) return J({ error: 'Already handled' }, 400);
      if (!cfg.on) return J({ error: 'Social is closed. Press OPEN first' }, 400);
      if (typeof b.cap === 'string') j.cap = b.cap.slice(0, 2200);
      j.ok = { by: me.name || me.u, at: Date.now() }; j.st = j.when && j.when > Date.now() + 60e3 ? 'sched' : 'work'; if (j.st === 'work') j.when = null;
      if (j.auto) { const rm = await ratesMedia(env, 30 * 86400); if (rm) { j.items = [rm.post]; j.media = rm.post; if (rm.story) j.sItems = [rm.story]; } }   // 💱 the newest rate pictures
      if (j.st === 'work') await runJob(env, co, j, cfg, url.origin);
    } else if (b.act === 'reject') {
      if (!['review', 'draft'].includes(j.st)) return J({ error: 'Already handled' }, 400);
      j.st = 'rej'; j.rej = { by: me.name || me.u, at: Date.now(), why: String(b.why || '').slice(0, 200) };
    } else if (b.act === 'move') {
      if (!['sched', 'review', 'draft'].includes(j.st)) return J({ error: 'Only posts that did not go out can move' }, 400);
      const w = +b.when; if (!(w > Date.now() + 60e3)) return J({ error: 'Pick a time in the future' }, 400); j.when = Math.min(w, Date.now() + 28 * 864e5);
    } else if (b.act === 'del') {
      const T = j.t[b.k]; if (!T || T.st !== 'ok' || !['fbPost', 'fbStory'].includes(b.k)) return J({ error: 'Only Facebook posts can be deleted from here' }, 400);
      if (!T.pid) return J({ error: 'Facebook did not give this post an id' }, 400);
      await graph(`/${T.pid}`, {}, cfg.tok, 'DELETE'); j.t[b.k] = { ...T, st: 'del', delBy: me.name || me.u, delAt: Date.now() };
    } else if (b.act === 'stats') { const n = await statsRun(env, co, cfg, b.id ? [j] : L, b.id ? 2 : 30); await kvPut(env, `x:soc:stat:${co}`, String(Date.now())); await jobsSave(env, co, L); return J({ ok: true, n, jobs: L.slice(-300).reverse() }); }
    await jobsSave(env, co, L);
    await logAct(env, co, me, { approve: 'Approved', reject: 'Rejected', move: 'Moved', del: 'Deleted from Facebook' }[b.act], b.act === 'move' ? new Date(j.when + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' · ' + (j.cap || '').slice(0, 60) : b.act === 'reject' ? (b.why || '') + ' · ' + (j.cap || '').slice(0, 60) : (j.cap || '').slice(0, 80));
    return J({ ok: true, job: j });
  }
  if (b.act === 'ai') {
    const idea = String(b.idea || '').trim().slice(0, 400); if (!idea) return J({ error: 'Write the idea in a few words' }, 400);
    const qk = `x:soc:aiq:${co}:${kwDay()}`, n = +(await kvGet(env, qk)) || 0; if (n >= 40) return J({ error: 'The AI limit for today is used (40). Try tomorrow' }, 429); await kvPut(env, qk, String(n + 1));
    const m = P(await kvGet(env, `co:${co}:social:cfg`), {}), who = cfg.pageName || 'a currency exchange company in Kuwait';
    const lang = b.lang === 'ar' ? 'Arabic only (Gulf / Kuwaiti friendly tone)' : b.lang === 'en' ? 'English only' : 'Arabic first, then the same in English';
    if (b.mode === 'tr') { const ar = /[\u0600-\u06ff]/.test(idea.slice(0, 200)), src = String(b.idea || '').slice(0, 2000);
      const tr = await aiRun(env, { messages: [{ role: 'system', content: `Translate this social media caption from ${ar ? 'Arabic to English' : 'English to Arabic (Gulf friendly tone)'}. Keep the emojis and the hashtags as they are, keep numbers exactly. Return only the translation.` }, { role: 'user', content: src }], max_tokens: 700 });
      return J({ ok: true, txt: tr.replace(/^["'\s]+|["'\s]+$/g, '').slice(0, 2200), left: 39 - n }); }
    const txt = await aiRun(env, { messages: [
      { role: 'system', content: `You write short social media captions for ${who}. Write in ${lang}. Warm, clear, 2 to 4 short lines, a few fitting emojis, then 3 to 6 hashtags on the last line. Never invent prices, rates, offers, phone numbers or links that are not in the idea. Return only the caption text.` + (m.tags ? ` Always include these hashtags: ${String(m.tags).slice(0, 200)}` : '') },
      { role: 'user', content: idea }], max_tokens: 400 });
    return J({ ok: true, txt: txt.replace(/^["'\s]+|["'\s]+$/g, '').slice(0, 2200), left: 39 - n });
  }
  if (b.act === 'comments' || b.act === 'reply') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id), T = j && j.t[b.k]; if (!T || T.st !== 'ok') return J({ error: 'Not found' }, 404);
    const fb = b.k === 'fbPost', oid = fb ? T.pid : T.mid; if (!oid) return J({ error: 'No post id' }, 400);
    if (b.act === 'reply') { const msg = String(b.txt || '').trim().slice(0, 1000), cid = String(b.cid || '').replace(/[^\w]/g, ''); if (!msg || !cid) return J({ error: 'Write the answer' }, 400);
      await graph(fb ? `/${cid}/comments` : `/${cid}/replies`, { message: msg }, cfg.tok); await logAct(env, co, me, 'Answered a comment', msg.slice(0, 80));
      { const nk = `x:soc:cnew:${co}`, N = P(await kvGet(env, nk), []); if (N.some((c) => c.cid === cid)) await kvPut(env, nk, N.filter((c) => c.cid !== cid)); } return J({ ok: true }); }
    const r = fb ? await graph(`/${oid}/comments`, { fields: 'id,message,from{name},created_time,comment_count', limit: '30', order: 'reverse_chronological' }, cfg.tok, 'GET')
      : await graph(`/${oid}/comments`, { fields: 'id,text,username,timestamp,replies{text,username}', limit: '30' }, cfg.tok, 'GET');
    return J({ ok: true, list: (r.data || []).map((c) => fb ? { id: c.id, who: (c.from && c.from.name) || '—', txt: c.message || '', at: c.created_time, n: c.comment_count || 0 } : { id: c.id, who: c.username || '—', txt: c.text || '', at: c.timestamp, n: (c.replies && c.replies.data || []).length }) });
  }
  if (b.act === 'stopRep') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    L.forEach((x) => { if ((x.series || x.id) === (j.series || j.id)) { x.rep = null; if (x.st === 'sched') x.st = 'cancel'; } }); await jobsSave(env, co, L); await logAct(env, co, me, 'Stopped repeat', (j.cap || '').slice(0, 80)); return J({ ok: true });
  }
  if (b.act === 'tplSave' || b.act === 'tplDel') {
    const L = await tplOf(env, co);
    if (b.act === 'tplDel') { const it = L.find((x) => x.id === b.id); if (it) await binPut(env, co, me, 'social', `Social template ${String(it.name || '').slice(0, 60)}`, { lists: [{ k: `x:soc:tpl:${co}`, item: it }] }); await kvPut(env, `x:soc:tpl:${co}`, L.filter((x) => x.id !== b.id)); await logAct(env, co, me, 'Deleted a template'); return J({ ok: true }); }
    const name = String(b.name || '').trim().slice(0, 40), txt = String(b.txt || '').slice(0, 2200); if (!name || !txt.trim()) return J({ error: 'Write a name and the text' }, 400);
    const x = L.find((y) => y.id === b.id); if (x) Object.assign(x, { name, txt }); else L.push({ id: rid(8), name, txt, by: me.name || me.u });
    await kvPut(env, `x:soc:tpl:${co}`, L.slice(-40)); return J({ ok: true, tpls: L });
  }
  if (b.act === 'cancel') {
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    if (!['sched', 'review', 'draft'].includes(j.st)) return J({ error: 'Already sent' }, 400);
    if (!me.admin && j.byU !== me.u) return J({ error: 'Only the admin' }, 403); j.st = 'cancel'; await jobsSave(env, co, L); await logAct(env, co, me, 'Cancelled', (j.cap || '').slice(0, 80)); return J({ ok: true });
  }
  if (b.act === 'retry') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    if (!cfg.on) return J({ error: 'Social is closed. Press OPEN first' }, 400);
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    for (const k of TG) if (j.t[k] && j.t[k].st === 'err') j.t[k] = { st: 'wait' };
    await runJob(env, co, j, cfg, url.origin); await jobsSave(env, co, L); await logAct(env, co, me, 'Tried again', (j.cap || '').slice(0, 80)); return J({ ok: true, job: j });
  }
  if (b.act === 'tagSave' || b.act === 'tagDel') {   // #️⃣ hashtag sets
    const k = `x:soc:tags:${co}`, L = P(await kvGet(env, k), []);
    if (b.act === 'tagDel') { const it = L.find((x) => x.id === b.id); if (it) await binPut(env, co, me, 'social', `Hashtag set ${it.name}`, { lists: [{ k, item: it }] }); const L2 = L.filter((x) => x.id !== b.id); await kvPut(env, k, L2); return J({ ok: true, tags: L2 }); }
    const name = String(b.name || '').trim().slice(0, 30), txt = String(b.txt || '').match(/#[\p{L}\p{N}_]+/gu); if (!name || !txt) return J({ error: 'Write a name and the hashtags' }, 400);
    L.push({ id: rid(8), name, txt: [...new Set(txt)].slice(0, 30).join(' ') }); await kvPut(env, k, L.slice(-30)); return J({ ok: true, tags: L });
  }
  if (b.act === 'note') {   // 🗒 team notes on a post
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    if (!me.admin && j.byU !== me.u) return J({ error: 'Only the admin or the writer' }, 403);
    const txt = String(b.txt || '').trim().slice(0, 400); if (!txt) return J({ error: 'Write the note' }, 400);
    (j.notes = j.notes || []).push({ by: me.name || me.u, byU: me.u, at: Date.now(), txt }); j.notes = j.notes.slice(-30); await jobsSave(env, co, L);
    if (!me.admin && push && push.note) { try { await push.note(env, co, { t: `🗒 ${me.name || me.u}: note on a social post`, b: txt.slice(0, 120), k: 'social', href: 'social.html' }); } catch (e) {} }
    return J({ ok: true, job: j });
  }
  if (b.act === 'ever') {   // ♻ an evergreen post: posted again when the queue is empty for a week
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    j.ever = !!b.on; if (j.ever) for (const m of [...(j.items || [j.media]), ...(j.sItems || [])]) await keepMedia(env, m, 400 * 86400);   // the files stay while it is evergreen
    await jobsSave(env, co, L); await logAct(env, co, me, j.ever ? 'Marked evergreen' : 'Unmarked evergreen', (j.cap || '').slice(0, 80)); return J({ ok: true, job: j });
  }
  if (b.act === 'bioSave') {   // 🔗 the public link page for the Instagram bio
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const okU = (u) => /^(https:\/\/|tel:\+?[\d ]{5,20}$)/i.test(u);
    const links = (Array.isArray(b.links) ? b.links : []).map((l) => ({ t: String(l.t || '').trim().slice(0, 40), u: String(l.u || '').trim().slice(0, 300) })).filter((l) => l.t && okU(l.u)).slice(0, 12);
    const wa = String(b.wa || '').replace(/\D/g, '').slice(0, 15);
    const bio = { on: !!b.on, title: String(b.title || '').slice(0, 60), sub: String(b.sub || '').slice(0, 140), wa, rates: !!b.rates, links, by: me.name || me.u, at: Date.now() };
    await kvPut(env, `x:soc:bio:${co}`, bio); await logAct(env, co, me, `Link page ${bio.on ? 'ON' : 'OFF'}`); return J({ ok: true, bio });
  }
  if (b.act === 'cdone') {   // ✓ a new comment that needs no answer
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const nk = `x:soc:cnew:${co}`, N = P(await kvGet(env, nk), []), keep = b.all ? [] : N.filter((c) => c.cid !== b.cid); await kvPut(env, nk, keep); return J({ ok: true, cnew: keep });
  }
  if (b.act === 'slotsSave') {   // 🕒 fixed posting times for the queue
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const o = await ownOf(env, co), slots = (Array.isArray(b.slots) ? b.slots : []).filter((s) => s && s.d >= 0 && s.d <= 6 && /^\d\d:\d\d$/.test(s.h || '')).map((s) => ({ d: +s.d, h: s.h })).slice(0, 28);
    await kvPut(env, `x:soc:cfg:${co}`, { ...o, slots }); await logAct(env, co, me, 'Saved posting times', slots.length + ''); return J({ ok: true, slots });
  }
  if (b.act === 'qrSave') {
    const L = (Array.isArray(b.list) ? b.list : []).map((s) => String(s || '').trim().slice(0, 500)).filter(Boolean).slice(0, 30);
    await kvPut(env, `x:soc:qr:${co}`, L); await logAct(env, co, me, 'Saved replies', L.length + ''); return J({ ok: true, qrs: L });
  }
  if (b.act === 'autoSave') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const o = await ownOf(env, co), to = {}; for (const k of TG) if (b.to && b.to[k]) to[k] = 1;
    const auto = { on: !!b.on, pct: Math.min(20, Math.max(0.05, +b.pct || 0.5)), curs: (Array.isArray(b.curs) ? b.curs : []).map((c) => String(c).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3)).filter(Boolean).slice(0, 40), to };
    await kvPut(env, `x:soc:cfg:${co}`, { ...o, auto, origin: url.origin }); if (auto.on) await kvPut(env, `x:soc:rbase:${co}`, { R: await retailRates(env, co), at: Date.now() });   // counts from today's rates
    await logAct(env, co, me, `Auto rate posts ${auto.on ? 'ON' : 'OFF'}`, auto.on ? `${auto.pct}% · ${auto.curs.join(' ') || 'all'}` : ''); return J({ ok: true, auto });
  }
  return J({ error: 'Unknown action' }, 400);
}

// ⏱ each minute: scheduled posts whose time came, and videos Meta is still processing
export async function socialTick(env, push) {
  const r = await env.DB.prepare("SELECT k FROM kv WHERE k >= 'x:soc:jobs:' AND k < 'x:soc:jobs:\uffff'").all().catch(() => ({ results: [] }));
  for (const { k } of r.results || []) {
    const co = k.slice('x:soc:jobs:'.length), L = await jobsOf(env, co), now = Date.now();
    const due = L.filter((j) => (j.st === 'sched' && j.when <= now) || j.st === 'work');
    const cfg = await cfgOf(env, co); if (!cfg.tok) continue;
    // 📊 once an hour: refresh the numbers of the posts of the last 14 days
    const sk = `x:soc:stat:${co}`; if (now - (+(await kvGet(env, sk)) || 0) > 3600e3) { await kvPut(env, sk, String(now)); const L1 = await jobsOf(env, co); if (await statsRun(env, co, cfg, L1)) await jobsSave(env, co, L1); }
    // 📅 3 days before an occasion, 9:00 Kuwait: a reminder to prepare the post
    { const kt = new Date(now + 3 * 3600e3); if (kt.getUTCHours() >= 9 && push && push.note) for (const o of occNext(now, 3)) { if (o.n !== 3) continue; const ok = `x:soc:occ:${co}:${o.id}`; if (await kvGet(env, ok)) continue; await kvPut(env, ok, '1');
      try { await push.note(env, co, { t: `📅 ${o.en} in 3 days`, b: `${o.d.slice(8)}/${o.d.slice(5, 7)} · prepare the post${o.moon ? ' (the date can move a day with the moon)' : ''}`, k: 'social', href: 'social.html?occ=' + o.id }); } catch (e) {} } }
    // 📊 Sunday 9:00 Kuwait: the weekly report is ready
    { const kt = new Date(now + 3 * 3600e3), wk = `x:soc:wkn:${co}`; if (kt.getUTCDay() === 0 && kt.getUTCHours() >= 9 && (await kvGet(env, wk)) !== kwDay(now) && push && push.note) { await kvPut(env, wk, kwDay(now));
      const W = await weekOf(env, co, now); if (W.now.posts || W.now.stories) { try { await push.note(env, co, { t: '📊 Social weekly report ready', b: `${W.now.posts} posts · ❤ ${W.now.l} · 💬 ${W.now.c}`, k: 'social', href: 'social.html?week=1' }); } catch (e) {} } } }
    if (cfg.on) { try { await autoRates(env, co, cfg, push); } catch (e) {} try { await evergreen(env, co, cfg); } catch (e) {} }
    { const ck = `x:soc:cwt:${co}`; if (now - (+(await kvGet(env, ck)) || 0) > 15 * 60e3) { await kvPut(env, ck, String(now)); try { await watchComments(env, co, cfg, push); } catch (e) {} } }
    if (!due.length || !cfg.on) continue;
    const born = [];
    for (const j of due.slice(0, 5)) { if (j.st === 'sched') { j.st = 'work';
        if (j.live) { const rm = await ratesMedia(env); if (rm) { j.items = [rm.post]; j.media = rm.post; if (rm.story) j.sItems = [rm.story]; } } }   // 🖼 the newest rate pictures at the time it goes out
      await runJob(env, co, j, cfg, cfg.origin); if ((j.st === 'err' || j.st === 'part') && push) { try { await (push.push || push)(co); } catch (e) {} }
      if (j.rep && j.st !== 'work' && !j.nx) { const n = await nextOf(env, j); j.nx = n.id; born.push(n); } }
    // save only what this run changed: a post added meanwhile stays
    const L2 = await jobsOf(env, co), byId = new Map(due.slice(0, 5).map((j) => [j.id, j]));
    await jobsSave(env, co, [...L2.map((j) => byId.get(j.id) || j), ...born]);
  }
}

// 📣 a currency post from the Rate Posts page (postcur.js): published now through the same Facebook / Instagram link, listed with the Social posts
export async function socialPublish(env, co, o, origin) {
  const cfg = await cfgOf(env, co);
  const items = (o.items || []).filter(okMedia).slice(0, 10).map(cleanMedia), sItems = (o.sItems || []).filter(okMedia).slice(0, 10).map(cleanMedia);
  if (!items.length) throw new Error('No picture');
  const t = {}; for (const k of TG) if (o.to && o.to[k]) t[k] = { st: 'wait' };
  if (!Object.keys(t).length) throw new Error('Pick where to publish');
  if (!cfg.tok) throw new Error('The Facebook / Instagram link is not set');
  if (!cfg.on) throw new Error('Social is closed. Press OPEN on the Social page first');
  if ((t.fbPost || t.fbStory) && (!cfg.page || !cfg.fbOn)) throw new Error(!cfg.page ? 'The Facebook page is not linked' : 'Facebook is OFF');
  if ((t.igPost || t.igStory) && (!cfg.ig || !cfg.igOn)) throw new Error(!cfg.ig ? 'The Instagram account is not linked' : 'Instagram is OFF');
  const job = { id: rid(10), at: Date.now(), by: o.by || 'System', byU: o.byU || '', when: null, items, media: items[0], ...(sItems.length ? { sItems } : {}), fc: '', cap: String(o.cap || '').slice(0, 2200), t, st: 'work', pc: (o.codes || []).slice(0, 10) };
  await runJob(env, co, job, cfg, origin || cfg.origin);
  const L = await jobsOf(env, co); L.push(job); await jobsSave(env, co, L);
  await logAct(env, co, { name: job.by }, o.auto ? 'Auto-published' : 'Published', `Currency post ${job.pc.join(', ')}`);
  return job;
}
