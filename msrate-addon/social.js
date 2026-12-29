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
async function stepOne(key, T, m, cap, cfg, mediaUrl) {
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
  const items = key.endsWith('Story') && job.sItems && job.sItems.length ? job.sItems : job.items && job.items.length ? job.items : [job.media], cap = job.cap || '';   // stories can have their own tall picture
  T.n = (T.n || 0) + 1;
  if (items.length === 1) return stepOne(key, T, items[0], cap, cfg, urlOf(items[0]));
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
    try { job.t[k] = await step(k, { ...T }, job, cfg, urlOf); }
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

const tplOf = async (env, co) => P(await kvGet(env, `x:soc:tpl:${co}`), []);
const okMedia = (m) => m && /^[a-z2-9]{24}$/.test(m.id || '') && ['image', 'video'].includes(m.kind) && ['jpg', 'mp4', 'mov'].includes(m.ext);
const cleanMedia = (m) => ({ id: m.id, ct: m.ct, kind: m.kind, ext: m.ext, size: +m.size || 0, w: +m.w || 0, h: +m.h || 0 });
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
    const jobs = (await jobsOf(env, co)).slice(-300).reverse();
    const m = P(await kvGet(env, `co:${co}:social:cfg`), {}), tpls = await tplOf(env, co);
    const rateTpl = [m.capAr, m.capEn].filter(Boolean).join('\n\n') + (m.tags ? '\n\n' + m.tags : '');
    return J({ cfg: { page: !!cfg.page, ig: !!cfg.ig, pageName: cfg.pageName, igName: cfg.igName, hasTok: !!cfg.tok, on: cfg.on, fbOn: cfg.fbOn, igOn: cfg.igOn, onBy: cfg.by || '', onAt: cfg.at || null },
      me: me.u, jobs, tpls: rateTpl.trim() ? [{ id: 'rates', name: 'Rate posts', txt: rateTpl.trim(), fixed: 1 }, ...tpls] : tpls, admin: !!me.admin, now: Date.now() });
  }
  if (url.searchParams.get('up') === '1') {
    // ⬆ the file itself (raw body); the page sends pictures already turned into JPEG
    if (!env.MSRATE) return J({ error: 'No file storage' }, 500);
    const ct = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase(), ok = { 'image/jpeg': 'jpg', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
    if (!ok[ct]) return J({ error: 'Use a JPG picture or an MP4 / MOV video' }, 400);
    const n = +(req.headers.get('Content-Length') || 0); if (n > MAX) return J({ error: 'The file is over 25 MB' }, 413);
    const buf = await req.arrayBuffer(); if (!buf.byteLength) return J({ error: 'Empty file' }, 400); if (buf.byteLength > MAX) return J({ error: 'The file is over 25 MB' }, 413);
    const id = rid(), when = Math.max(Date.now(), +url.searchParams.get('when') || 0), ttl = url.searchParams.get('keep') === '1' ? 30 * 86400 : Math.min(30 * 86400, Math.max(2 * 86400, Math.ceil((when - Date.now()) / 1000) + 2 * 86400));
    await env.MSRATE.put('sm:' + id, buf, { expirationTtl: ttl, metadata: { ct } });
    return J({ ok: true, media: { id, ct, kind: ct.startsWith('video') ? 'video' : 'image', ext: ok[ct], size: buf.byteLength }, url: `${url.origin}/sm/${id}.${ok[ct]}` });
  }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'onoff') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const o = await ownOf(env, co), f = b.which === 'fb' ? 'fbOn' : b.which === 'ig' ? 'igOn' : 'on';
    await kvPut(env, `x:soc:cfg:${co}`, { ...o, [f]: !!b.on, by: me.name || me.u, at: Date.now(), origin: url.origin });
    return J({ ok: true, which: f, on: !!b.on });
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
    const job = { id: rid(10), at: Date.now(), by: me.name || me.u, byU: me.u, when: when || null, items: its, media: its[0], ...(sIts ? { sItems: sIts } : {}), cap: String(b.cap || '').slice(0, 2200), t, st: review ? 'review' : draft ? 'draft' : when ? 'sched' : 'work' };
    if (job.st === 'work') await runJob(env, co, job, cfg, url.origin);
    const L = await jobsOf(env, co); L.push(job); await jobsSave(env, co, L);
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
    await jobsSave(env, co, L); return J({ ok: true, job: j });
  }
  if (b.act === 'tplSave' || b.act === 'tplDel') {
    const L = await tplOf(env, co);
    if (b.act === 'tplDel') { await kvPut(env, `x:soc:tpl:${co}`, L.filter((x) => x.id !== b.id)); return J({ ok: true }); }
    const name = String(b.name || '').trim().slice(0, 40), txt = String(b.txt || '').slice(0, 2200); if (!name || !txt.trim()) return J({ error: 'Write a name and the text' }, 400);
    const x = L.find((y) => y.id === b.id); if (x) Object.assign(x, { name, txt }); else L.push({ id: rid(8), name, txt, by: me.name || me.u });
    await kvPut(env, `x:soc:tpl:${co}`, L.slice(-40)); return J({ ok: true, tpls: L });
  }
  if (b.act === 'cancel') {
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    if (!['sched', 'review', 'draft'].includes(j.st)) return J({ error: 'Already sent' }, 400);
    if (!me.admin && j.byU !== me.u) return J({ error: 'Only the admin' }, 403); j.st = 'cancel'; await jobsSave(env, co, L); return J({ ok: true });
  }
  if (b.act === 'retry') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    if (!cfg.on) return J({ error: 'Social is closed. Press OPEN first' }, 400);
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    for (const k of TG) if (j.t[k] && j.t[k].st === 'err') j.t[k] = { st: 'wait' };
    await runJob(env, co, j, cfg, url.origin); await jobsSave(env, co, L); return J({ ok: true, job: j });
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
    if (!due.length || !cfg.on) continue;
    for (const j of due.slice(0, 5)) { if (j.st === 'sched') j.st = 'work'; await runJob(env, co, j, cfg, cfg.origin); if ((j.st === 'err' || j.st === 'part') && push) { try { await push(co); } catch (e) {} } }
    // save only what this run changed: a post added meanwhile stays
    const L2 = await jobsOf(env, co), byId = new Map(due.slice(0, 5).map((j) => [j.id, j]));
    await jobsSave(env, co, L2.map((j) => byId.get(j.id) || j));
  }
}
