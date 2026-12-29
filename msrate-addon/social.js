// 📣 Social: upload a picture or a video once, publish it to the Facebook page (post / story) and Instagram (post or reel / story),
// now or at a set time. Admins (and the users the admin adds) only.
// kv (D1): x:soc:cfg:<co>  = { page, ig, tok, pageName, igName, users: [u], by, at }   — tok never leaves the server
//          x:soc:jobs:<co> = [{ id, at, by, when, media: { id, ct, kind, ext, size }, cap, t: { fbPost, fbStory, igPost, igStory: { st, err, link, c, v, n } }, st }]
// media (KV binding MSRATE): sm:<id> → the file, kept until two days after its publish time; served publicly at /sm/<id>.<ext> so Meta can fetch it.
const P = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
const G = 'https://graph.facebook.com/v21.0';
const MAX = 25 * 1024 * 1024;
const TG = ['fbPost', 'fbStory', 'igPost', 'igStory'];
const rid = (n = 24) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map((x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join(''); };
const cfgOf = async (env, co) => P(await kvGet(env, `x:soc:cfg:${co}`), {});
const jobsOf = async (env, co) => P(await kvGet(env, `x:soc:jobs:${co}`), []);
const jobsSave = (env, co, L) => kvPut(env, `x:soc:jobs:${co}`, L.slice(-300));
export const canSocial = async (env, me) => !!me && (me.admin || ((await cfgOf(env, me.co || '1001')).users || []).includes(me.u));

async function graph(path, params, tok, method = 'POST') {
  const u = new URL(G + path); let init = { method };
  if (method === 'GET') { Object.entries({ ...params, access_token: tok }).forEach(([k, v]) => u.searchParams.set(k, v)); }
  else { const f = new URLSearchParams(); Object.entries({ ...params, access_token: tok }).forEach(([k, v]) => f.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))); init.body = f; }
  const r = await fetch(u, init), j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && (j.error.error_user_msg || j.error.message)) || 'Meta error ' + r.status);
  return j;
}

// one step for one target; returns the new target state. Videos on Instagram and Facebook stories take a few minutes: they come back here each minute.
async function step(key, T, job, cfg, mediaUrl) {
  const tok = cfg.tok, vid = job.media.kind === 'video', cap = job.cap || '';
  T.n = (T.n || 0) + 1;
  if (key === 'fbPost') {
    const j = vid ? await graph(`/${cfg.page}/videos`, { file_url: mediaUrl, description: cap }, tok) : await graph(`/${cfg.page}/photos`, { url: mediaUrl, caption: cap }, tok);
    const pid = j.post_id || j.id; return { st: 'ok', link: vid ? `https://www.facebook.com/${cfg.page}/videos/${j.id}` : `https://www.facebook.com/${pid}`, n: T.n };
  }
  if (key === 'fbStory') {
    if (!vid) { const ph = await graph(`/${cfg.page}/photos`, { url: mediaUrl, published: 'false' }, tok); const j = await graph(`/${cfg.page}/photo_stories`, { photo_id: ph.id }, tok); return { st: 'ok', link: j.post_id ? `https://www.facebook.com/${j.post_id}` : `https://www.facebook.com/${cfg.page}`, n: T.n }; }
    if (!T.v) { const s = await graph(`/${cfg.page}/video_stories`, { upload_phase: 'start' }, tok);
      const up = await fetch(s.upload_url, { method: 'POST', headers: { Authorization: 'OAuth ' + tok, file_url: mediaUrl } }); const uj = await up.json().catch(() => ({}));
      if (!up.ok || uj.error) throw new Error((uj.error && uj.error.message) || 'Facebook did not take the video');
      T.v = s.video_id; }
    const j = await graph(`/${cfg.page}/video_stories`, { upload_phase: 'finish', video_id: T.v }, tok);
    if (j.success === false) return { ...T, st: 'work' };
    return { st: 'ok', link: j.post_id ? `https://www.facebook.com/${j.post_id}` : `https://www.facebook.com/${cfg.page}`, n: T.n };
  }
  // Instagram: make a container, wait until it is ready, then publish it
  if (!T.c) { const p = { caption: cap }; if (key === 'igStory') p.media_type = 'STORIES'; else if (vid) p.media_type = 'REELS';
    if (key === 'igStory') delete p.caption; if (vid) p.video_url = mediaUrl; else p.image_url = mediaUrl;
    const c = await graph(`/${cfg.ig}/media`, p, tok); T.c = c.id; }
  const s = await graph(`/${T.c}`, { fields: 'status_code,status' }, tok, 'GET');
  if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram could not use the file' + (s.status ? ': ' + s.status : ''));
  if (s.status_code && s.status_code !== 'FINISHED') return { ...T, st: 'work' };
  const pub = await graph(`/${cfg.ig}/media_publish`, { creation_id: T.c }, tok);
  let link = ''; try { link = (await graph(`/${pub.id}`, { fields: 'permalink' }, tok, 'GET')).permalink || ''; } catch (e) {}
  return { st: 'ok', link: link || (cfg.igName ? `https://www.instagram.com/${cfg.igName}/` : ''), n: T.n };
}

async function runJob(env, co, job, cfg, origin) {
  const url = `${origin || cfg.origin || ''}/sm/${job.media.id}.${job.media.ext}`;
  for (const k of TG) { const T = job.t[k]; if (!T || T.st === 'ok' || T.st === 'err') continue;
    try { job.t[k] = await step(k, { ...T }, job, cfg, url); }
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

export async function socialApi(req, env, me, url) {
  const co = me.co || '1001';
  if (!(await canSocial(env, me))) return J({ error: 'Only the admin, or users the admin adds, can use Social' }, 403);
  const cfg = await cfgOf(env, co);
  if (req.method === 'GET') {
    const jobs = (await jobsOf(env, co)).slice(-60).reverse();
    return J({ cfg: { page: cfg.page || '', ig: cfg.ig || '', pageName: cfg.pageName || '', igName: cfg.igName || '', hasTok: !!cfg.tok, tokEnd: cfg.tok ? cfg.tok.slice(-4) : '', users: me.admin ? cfg.users || [] : undefined, at: cfg.at || null, by: cfg.by || '' },
      jobs, admin: !!me.admin, now: Date.now() });
  }
  if (url.searchParams.get('up') === '1') {
    // ⬆ the file itself (raw body); the page sends pictures already turned into JPEG
    if (!env.MSRATE) return J({ error: 'No file storage' }, 500);
    const ct = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase(), ok = { 'image/jpeg': 'jpg', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
    if (!ok[ct]) return J({ error: 'Use a JPG picture or an MP4 / MOV video' }, 400);
    const n = +(req.headers.get('Content-Length') || 0); if (n > MAX) return J({ error: 'The file is over 25 MB' }, 413);
    const buf = await req.arrayBuffer(); if (!buf.byteLength) return J({ error: 'Empty file' }, 400); if (buf.byteLength > MAX) return J({ error: 'The file is over 25 MB' }, 413);
    const id = rid(), when = Math.max(Date.now(), +url.searchParams.get('when') || 0), ttl = Math.min(30 * 86400, Math.max(2 * 86400, Math.ceil((when - Date.now()) / 1000) + 2 * 86400));
    await env.MSRATE.put('sm:' + id, buf, { expirationTtl: ttl, metadata: { ct } });
    return J({ ok: true, media: { id, ct, kind: ct.startsWith('video') ? 'video' : 'image', ext: ok[ct], size: buf.byteLength }, url: `${url.origin}/sm/${id}.${ok[ct]}` });
  }
  const b = await req.json().catch(() => ({}));
  if (b.act === 'cfg') {
    if (!me.admin) return J({ error: 'Only the admin' }, 403);
    const n = { ...cfg, page: String(b.page ?? cfg.page ?? '').replace(/\D/g, '').slice(0, 30), ig: String(b.ig ?? cfg.ig ?? '').replace(/\D/g, '').slice(0, 30), by: me.name || me.u, at: Date.now(), origin: url.origin };
    if (typeof b.tok === 'string' && b.tok.trim()) n.tok = b.tok.trim().slice(0, 600);
    if (Array.isArray(b.users)) n.users = b.users.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 30);
    // ✔ check what the key opens, and keep the names
    let chk = {};
    if (n.tok && n.page) { try { chk.page = (await graph(`/${n.page}`, { fields: 'name' }, n.tok, 'GET')).name; n.pageName = chk.page; } catch (e) { chk.pageErr = e.message; } }
    if (n.tok && n.ig) { try { chk.ig = (await graph(`/${n.ig}`, { fields: 'username' }, n.tok, 'GET')).username; n.igName = chk.ig; } catch (e) { chk.igErr = e.message; } }
    if (n.tok && n.page && !n.ig && !chk.pageErr) { try { const r = await graph(`/${n.page}`, { fields: 'instagram_business_account{id,username}' }, n.tok, 'GET'); if (r.instagram_business_account) { n.ig = r.instagram_business_account.id; n.igName = r.instagram_business_account.username; chk.ig = n.igName; chk.igFound = 1; } } catch (e) {} }
    await kvPut(env, `x:soc:cfg:${co}`, n);
    return J({ ok: true, chk, cfg: { page: n.page, ig: n.ig, pageName: n.pageName || '', igName: n.igName || '', hasTok: !!n.tok, tokEnd: n.tok ? n.tok.slice(-4) : '', users: n.users || [] } });
  }
  if (b.act === 'post') {
    const m = b.media || {}; if (!/^[a-z2-9]{24}$/.test(m.id || '') || !['image', 'video'].includes(m.kind) || !['jpg', 'mp4', 'mov'].includes(m.ext)) return J({ error: 'Upload the file first' }, 400);
    const t = {}; for (const k of TG) if (b.to && b.to[k]) t[k] = { st: 'wait' };
    if (!Object.keys(t).length) return J({ error: 'Pick where to publish' }, 400);
    if ((t.fbPost || t.fbStory) && !cfg.page) return J({ error: 'Add the Facebook page in Settings first' }, 400);
    if ((t.igPost || t.igStory) && !cfg.ig) return J({ error: 'Add the Instagram account in Settings first' }, 400);
    if (!cfg.tok) return J({ error: 'Add the Meta key in Settings first' }, 400);
    const when = +b.when > Date.now() + 60e3 ? Math.min(+b.when, Date.now() + 28 * 864e5) : 0;
    const job = { id: rid(10), at: Date.now(), by: me.name || me.u, when: when || null, media: { id: m.id, ct: m.ct, kind: m.kind, ext: m.ext, size: +m.size || 0 }, cap: String(b.cap || '').slice(0, 2200), t, st: when ? 'sched' : 'work' };
    if (!when) await runJob(env, co, job, cfg, url.origin);
    const L = await jobsOf(env, co); L.push(job); await jobsSave(env, co, L);
    return J({ ok: true, job });
  }
  if (b.act === 'cancel') {
    const L = await jobsOf(env, co), j = L.find((x) => x.id === b.id); if (!j) return J({ error: 'Not found' }, 404);
    if (j.st !== 'sched') return J({ error: 'Already sent' }, 400); j.st = 'cancel'; await jobsSave(env, co, L); return J({ ok: true });
  }
  if (b.act === 'retry') {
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
    const due = L.filter((j) => (j.st === 'sched' && j.when <= now) || j.st === 'work'); if (!due.length) continue;
    const cfg = await cfgOf(env, co); if (!cfg.tok) continue;
    for (const j of due.slice(0, 5)) { if (j.st === 'sched') j.st = 'work'; await runJob(env, co, j, cfg, cfg.origin); if ((j.st === 'err' || j.st === 'part') && push) { try { await push(co); } catch (e) {} } }
    // save only what this run changed: a post added meanwhile stays
    const L2 = await jobsOf(env, co), byId = new Map(due.slice(0, 5).map((j) => [j.id, j]));
    await jobsSave(env, co, L2.map((j) => byId.get(j.id) || j));
  }
}
