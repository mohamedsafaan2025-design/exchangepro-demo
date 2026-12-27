// 🟢 WhatsApp official (Meta WhatsApp Cloud API): customer chats with no program and no always-on computer.
// Meta sends each customer message to /api/x/wac/hook/<co> (signed with the app secret); staff replies go out
// from here. Free-tier guard: replies stop at the monthly free limit, and a reply more than 24 h after the
// customer's last message is refused (WhatsApp would only allow a paid template) — answer those from the
// WhatsApp Business app on the phone (Coexistence), which is free and shows here too.
const GV = 'v23.0', G = 'https://graph.facebook.com/' + GV;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const pj = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch (e) { return d; } };
async function kvGet(env, k) { const r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first(); return r ? r.v : null; }
async function kvPut(env, k, v) { await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run(); }
const CFG0 = { on: false, pid: '', waba: '', token: '', secret: '', verify: '', cap: 1000, warn: 950 };
export async function wacCfg(env, co) { return { ...CFG0, ...pj(await kvGet(env, `x:wac:${co}`), {}) }; }
const month = (t = Date.now()) => new Date(t + 3 * 3600e3).toISOString().slice(0, 7);   // Kuwait month
const cntKey = (co, t) => `x:wac:n:${co}:${month(t)}`;
const digits = (s) => String(s || '').replace(/\D/g, '');
export const canSetup = (me) => !!(me && (me.admin || (me.perms || []).includes('customers.setup')));
const canReply = (me) => !!(me && (me.admin || (me.pages || []).includes('customers') || (me.perms || []).includes('customers.dash')));
const rnd = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
const T = (ar, en, isAr) => (isAr ? ar : en);

async function graph(cfg, path, init = {}) {
  const r = await fetch(G + path, { ...init, headers: { Authorization: 'Bearer ' + cfg.token, ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = new Error((j.error && (j.error.error_user_msg || j.error.message)) || 'WhatsApp error ' + r.status); e.code = j.error && j.error.code; throw e; }
  return j;
}

// ---------- settings + status (signed-in) ----------
export async function wacApi(req, env, me, url) {
  const co = me.co, cfg = await wacCfg(env, co), ar = (req.headers.get('Accept-Language') || '').startsWith('ar');
  if (req.method === 'GET') {
    const n = +(await kvGet(env, cntKey(co))) || 0, seen = pj(await kvGet(env, `x:wac:seen:${co}`), {});
    const out = { on: !!cfg.on, n, cap: cfg.cap, warn: cfg.warn, month: month(), seen: seen.at || 0, err: seen.err || '', setup: canSetup(me) };
    if (canSetup(me)) Object.assign(out, { pid: cfg.pid, waba: cfg.waba, hasToken: !!cfg.token, hasSecret: !!cfg.secret, verify: cfg.verify, hook: `${url.origin}/api/x/wac/hook/${co}`, name: cfg.name || '', number: cfg.number || '' });
    if (url.searchParams.get('cid')) out.win = await winOf(env, co, url.searchParams.get('cid'));
    return json(out);
  }
  if (!canSetup(me)) return json({ error: T('بس الأدمن أو اللي عنده صلاحية إعداد خدمة العملاء', 'Admins or Customer Care setup only', ar) }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.act === 'cfg') {
    const c = { ...cfg };
    for (const k of ['pid', 'waba']) if (b[k] != null) c[k] = digits(b[k]).slice(0, 30);
    for (const k of ['token', 'secret']) if (typeof b[k] === 'string' && b[k].trim()) c[k] = b[k].trim().slice(0, 600);
    if (b.cap != null) { const v = Math.round(+b.cap); if (!(v >= 0 && v <= 100000)) return json({ error: 'Limit: 0–100000' }, 400); c.cap = v; c.warn = Math.max(0, Math.round(v * 0.95)); }
    if (!c.verify) c.verify = rnd(24);
    if (b.on === true && (!c.pid || !c.token || !c.secret)) return json({ error: T('حط Phone number ID والمفتاح وApp secret أول', 'Fill in the Phone number ID, the token and the App secret first', ar) }, 400);
    if (b.on != null) c.on = !!b.on;
    await kvPut(env, `x:wac:${co}`, c);
    return json({ ok: true });
  }
  if (b.act === 'test') {
    if (!cfg.pid || !cfg.token) return json({ error: T('حط Phone number ID والمفتاح أول', 'Fill in the Phone number ID and the token first', ar) }, 400);
    try {
      const j = await graph(cfg, `/${cfg.pid}?fields=display_phone_number,verified_name,quality_rating,code_verification_status`);
      await kvPut(env, `x:wac:${co}`, { ...cfg, name: j.verified_name || '', number: j.display_phone_number || '' });
      return json({ ok: true, name: j.verified_name, number: j.display_phone_number, quality: j.quality_rating });
    } catch (e) { return json({ error: e.message }, 400); }
  }
  return json({ error: 'Unknown action' }, 400);
}

// the 24-hour customer-service window of a chat (free replies only inside it)
async function winOf(env, co, cid) {
  const r = await env.DB.prepare(`SELECT MAX(at) t FROM ibx_msg WHERE co=? AND cid=? AND dir='in'`).bind(co, cid).first();
  const t = r && r.t ? +r.t : 0;
  return { last: t, left: t ? Math.max(0, t + 24 * 3600e3 - Date.now()) : 0 };
}

const isWaChat = (cid) => /^wa:/.test(cid || '') && !/@g\.us$/.test(cid);
function phoneOf(c) { const d = digits(c.phone); if (d.length >= 8) return d; const m = /^wa:(\d{8,15})@c\.us$/.exec(c.cid); return m ? m[1] : ''; }
const MIME_KIND = (m) => (/^image\/(jpeg|png)$/.test(m) ? 'image' : /^video\/(mp4|3gpp)$/.test(m) ? 'video' : /^audio\//.test(m) ? 'audio' : 'document');
const EXT_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', mp4: 'video/mp4', ogg: 'audio/ogg', mp3: 'audio/mpeg', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt: 'text/plain' };
function b64ToBytes(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function bytesToB64(u) { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }

// ---------- a staff reply (POST /api/inbox/send for a WhatsApp chat while the official link is on) ----------
export async function wacTakes(env, co, path, body) {
  const cfg = await wacCfg(env, co); if (!cfg.on) return false;
  if (path === '/api/inbox/send') return isWaChat(body && body.cid);
  if (path === '/api/inbox/retry') { const m = await env.DB.prepare('SELECT cid, dir FROM ibx_msg WHERE co=? AND id=?').bind(co, +(body && body.id) || 0).first(); return !!(m && m.dir === 'out' && isWaChat(m.cid)); }
  return false;
}
export async function wacSend(env, me, path, b, ar) {
  const co = me.co, cfg = await wacCfg(env, co), now = Date.now();
  if (!canReply(me)) return json({ error: T('دورك ما يسمح بالرد', 'Your role may not reply', ar) }, 403);
  let retry = null;
  if (path === '/api/inbox/retry') {
    retry = await env.DB.prepare('SELECT * FROM ibx_msg WHERE co=? AND id=?').bind(co, +b.id || 0).first();
    if (!retry || retry.st !== 'err') return json({ error: T('الرسالة مو فاشلة', 'This message did not fail', ar) }, 400);
    b = { cid: retry.cid, txt: retry.txt || '' };
    const md = await env.DB.prepare('SELECT data FROM ibx_media WHERE co=? AND id=?').bind(co, retry.id).first();
    if (md && md.data) { b.data = md.data; b.name = (pj(retry.media, {}) || {}).name || 'file'; }
  }
  const c = await env.DB.prepare('SELECT * FROM ibx_conv WHERE co=? AND cid=?').bind(co, b.cid).first();
  if (!c) return json({ error: T('المحادثة مو موجودة', 'Chat not found', ar) }, 404);
  const to = phoneOf(c); if (!to) return json({ error: T('ما عندنا رقم تلفون لهالمحادثة', 'This chat has no phone number', ar) }, 400);
  const txt = String(b.txt || '').slice(0, 4096);
  if (!txt.trim() && !b.data) return json({ error: T('اكتب رسالة', 'Write a message', ar) }, 400);
  // free-tier guards
  const w = await winOf(env, co, c.cid);
  if (!w.left) return json({ error: T('مرّ أكثر من 24 ساعة على آخر رسالة من العميل، وواتساب ما يسمح بالرد إلا برسالة مدفوعة. رد عليه من تطبيق WhatsApp Business على التلفون (مجاني) أو انتظر لين يكتب لكم.', 'More than 24 h since the customer last wrote: WhatsApp now allows only a paid template. Answer from the WhatsApp Business app on the phone (free), or wait until the customer writes.', ar), code: 'window' }, 409);
  const n = +(await kvGet(env, cntKey(co))) || 0;
  if (cfg.cap && n >= cfg.cap) return json({ error: T(`خلصت الردود المجانية لهالشهر (${cfg.cap}). كمّل من تطبيق WhatsApp Business على التلفون، وهو مجاني ويبان هنا.`, `This month's free replies are used up (${cfg.cap}). Carry on from the WhatsApp Business app on the phone: it is free and shows here.`, ar), code: 'cap' }, 429);
  // attachment
  let file = null;
  if (b.data) {
    const s = String(b.data), m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(s), name = String(b.name || 'file').slice(0, 120);
    const mime = (m && m[1] && m[1] !== 'undefined' ? m[1] : EXT_MIME[(name.split('.').pop() || '').toLowerCase()]) || 'application/octet-stream';
    const bytes = b64ToBytes(m ? m[3] : s);
    if (bytes.length > 16e6) return json({ error: T('الملف كبير (الحد 16 ميجا)', 'File too big (16 MB max)', ar) }, 400);
    file = { mime, name, bytes, url: `data:${mime};base64,${m ? m[3] : s}` };
  }
  const kind = file ? ({ image: 'image', video: 'video', audio: 'audio', document: 'doc' })[MIME_KIND(file.mime)] : 'text';
  const media = file ? JSON.stringify({ mime: file.mime, name: kind === 'doc' ? file.name : '', size: file.bytes.length }) : null;
  let id;
  if (retry) { id = retry.id; await env.DB.prepare(`UPDATE ibx_msg SET st='s', err=NULL, at=?, by=? WHERE co=? AND id=?`).bind(now, me.u, co, id).run(); }
  else {
    const r = await env.DB.prepare(`INSERT INTO ibx_msg (co, cid, dir, kind, txt, media, at, by, st) VALUES (?, ?, 'out', ?, ?, ?, ?, ?, 's') RETURNING id`).bind(co, c.cid, kind, txt, media, now, me.u).first();
    id = r.id;
    if (file && file.url.length < 2.6e6) { await env.DB.prepare('INSERT OR REPLACE INTO ibx_media (id, co, data) VALUES (?, ?, ?)').bind(id, co, file.url).run(); await env.DB.prepare('UPDATE ibx_msg SET media=? WHERE co=? AND id=?').bind(JSON.stringify({ ...JSON.parse(media), url: '/api/inbox/media?id=' + id }), co, id).run(); }
  }
  const last = txt.trim() ? txt.slice(0, 200) : '📎 ' + (file ? file.name : '');
  await env.DB.prepare(`UPDATE ibx_conv SET last_at=?, last_txt=?, last_dir='out', unread=0, ver=?, who=COALESCE(NULLIF(who,''), ?) WHERE co=? AND cid=?`).bind(now, last, now, me.u, co, c.cid).run();
  try {
    const msg = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
    if (b.to) { const q = await env.DB.prepare('SELECT ext FROM ibx_msg WHERE co=? AND id=?').bind(co, +b.to).first(); if (q && /^c:/.test(q.ext || '')) msg.context = { message_id: q.ext.slice(2) }; }
    if (file) {
      const fd = new FormData(); fd.append('messaging_product', 'whatsapp'); fd.append('type', file.mime); fd.append('file', new Blob([file.bytes], { type: file.mime }), file.name);
      const up = await graph(cfg, `/${cfg.pid}/media`, { method: 'POST', body: fd });
      const t = MIME_KIND(file.mime); msg.type = t; msg[t] = { id: up.id };
      if (txt.trim() && t !== 'audio') msg[t].caption = txt.slice(0, 1024);
      if (t === 'document') msg[t].filename = file.name;
    } else { msg.type = 'text'; msg.text = { body: txt, preview_url: /https?:\/\//.test(txt) }; }
    const j = await graph(cfg, `/${cfg.pid}/messages`, { method: 'POST', body: JSON.stringify(msg) });
    const wid = j.messages && j.messages[0] && j.messages[0].id;
    await env.DB.prepare(`UPDATE ibx_msg SET st='ok', ext=?, sat=? WHERE co=? AND id=?`).bind(wid ? 'c:' + wid : null, Date.now(), co, id).run();
    await kvPut(env, cntKey(co), String(n + 1));
    return json({ ok: true, id });
  } catch (e) {
    const err = e.code === 131047 || e.code === 470 ? T('مرّ أكثر من 24 ساعة — رد من التطبيق على التلفون', 'More than 24 h — answer from the app on the phone', ar) : String(e.message || 'Not sent').slice(0, 300);
    await env.DB.prepare(`UPDATE ibx_msg SET st='err', err=? WHERE co=? AND id=?`).bind(err, co, id).run();
    await env.DB.prepare('UPDATE ibx_conv SET ver=? WHERE co=? AND cid=?').bind(Date.now(), co, c.cid).run();
    return json({ error: err }, 502);
  }
}

// ---------- Meta → here ----------
async function hmacHex(secret, body) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const same = (a, b) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

export async function wacHook(req, env, url, co, ctx) {
  const cfg = await wacCfg(env, co);
  if (req.method === 'GET') {   // Meta's one-time check of the address
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && cfg.verify && same(url.searchParams.get('hub.verify_token') || '', cfg.verify);
    return ok ? new Response(url.searchParams.get('hub.challenge') || '', { headers: { 'Content-Type': 'text/plain' } }) : new Response('Forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('', { status: 405 });
  const raw = await req.text();
  if (!cfg.secret) return new Response('', { status: 403 });
  const sig = (req.headers.get('X-Hub-Signature-256') || '').replace(/^sha256=/, '');
  if (!sig || !same(sig, await hmacHex(cfg.secret, raw))) return new Response('Bad signature', { status: 401 });
  const body = pj(raw, {});
  const job = wacIn(env, co, cfg, body).catch((e) => kvPut(env, `x:wac:seen:${co}`, { at: Date.now(), err: String(e && e.message || e).slice(0, 200) }));
  if (ctx) ctx.waitUntil(job); else await job;
  return new Response('ok');
}

async function convFor(env, co, d, name, now) {
  const c = await env.DB.prepare(`SELECT * FROM ibx_conv WHERE co=? AND ch='wa' AND cid NOT LIKE '%@g.us' AND (cid=? OR phone=?) ORDER BY last_at DESC LIMIT 1`).bind(co, `wa:${d}@c.us`, d).first();
  if (c) return c;
  const cid = `wa:${d}@c.us`;
  await env.DB.prepare(`INSERT OR IGNORE INTO ibx_conv (co, cid, ch, wname, phone, last_at, unread, ver) VALUES (?, ?, 'wa', ?, ?, ?, 0, ?)`).bind(co, cid, name || null, d, now, now).run();
  return await env.DB.prepare('SELECT * FROM ibx_conv WHERE co=? AND cid=?').bind(co, cid).first();
}
async function autoWho(env, co, c) {
  if (c.who) return null;
  const cfg = pj(await kvGet(env, `co:${co}:ibx:cfg`), {}), a = cfg.auto || {};
  if (!a.on || !Array.isArray(a.who) || !a.who.length) return null;
  const R = (await env.DB.prepare(`SELECT who, COUNT(*) n FROM ibx_conv WHERE co=? AND done=0 AND who IS NOT NULL AND who<>'' GROUP BY who`).bind(co).all()).results || [];
  const load = Object.fromEntries(R.map((r) => [r.who, r.n]));
  return a.who.slice().sort((x, y) => (load[x] || 0) - (load[y] || 0))[0];
}
async function fetchMedia(env, cfg, mid) {
  try {
    const m = await graph(cfg, `/${mid}`);
    if (!m.url || (m.file_size && m.file_size > 1.9e6)) return { mime: m.mime_type || '', size: m.file_size || 0 };
    const r = await fetch(m.url, { headers: { Authorization: 'Bearer ' + cfg.token } });
    if (!r.ok) return { mime: m.mime_type || '', size: m.file_size || 0 };
    const u = new Uint8Array(await r.arrayBuffer()), mime = (m.mime_type || 'application/octet-stream').split(';')[0];
    return { mime, size: u.length, data: `data:${mime};base64,${bytesToB64(u)}` };
  } catch (e) { return { mime: '', size: 0 }; }
}
function readMsg(m) {
  const t = m.type;
  if (t === 'text') return { kind: 'text', txt: m.text && m.text.body || '' };
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(t)) { const o = m[t] || {}; return { kind: t === 'document' ? 'doc' : t, txt: o.caption || '', mid: o.id, name: o.filename || '' }; }
  if (t === 'location') { const l = m.location || {}; return { kind: 'location', txt: [l.name, l.address, `https://maps.google.com/?q=${l.latitude},${l.longitude}`].filter(Boolean).join('\n') }; }
  if (t === 'contacts') return { kind: 'contact', txt: (m.contacts || []).map((x) => [x.name && x.name.formatted_name, ...(x.phones || []).map((p) => p.phone)].filter(Boolean).join(' ')).join('\n') };
  if (t === 'button') return { kind: 'text', txt: m.button && m.button.text || '' };
  if (t === 'interactive') { const i = m.interactive || {}; return { kind: 'text', txt: (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || '' }; }
  if (t === 'reaction') return null;
  return { kind: 'text', txt: '[' + (t || 'message') + ']' };
}
async function addMsg(env, co, cfg, c, m, dir, by, now) {
  const ext = 'c:' + m.id;
  if (await env.DB.prepare('SELECT 1 FROM ibx_msg WHERE co=? AND ext=?').bind(co, ext).first()) return null;
  const x = readMsg(m); if (!x) return null;
  const at = m.timestamp ? +m.timestamp * 1000 : now;
  let media = null, data = null;
  if (x.mid) { const f = await fetchMedia(env, cfg, x.mid); media = JSON.stringify({ mime: f.mime, name: x.name, size: f.size }); data = f.data || null; }
  const r = await env.DB.prepare(`INSERT INTO ibx_msg (co, cid, dir, kind, txt, media, at, by, ext) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).bind(co, c.cid, dir, x.kind, x.txt, media, at, by, ext).first();
  if (data) { await env.DB.prepare('INSERT OR REPLACE INTO ibx_media (id, co, data) VALUES (?, ?, ?)').bind(r.id, co, data).run(); await env.DB.prepare('UPDATE ibx_msg SET media=? WHERE co=? AND id=?').bind(JSON.stringify({ ...JSON.parse(media), url: '/api/inbox/media?id=' + r.id }), co, r.id).run(); }
  return { at, last: (x.txt || '').slice(0, 200) || ({ image: '📷', video: '🎬', audio: '🎤', doc: '📄', sticker: '🙂', location: '📍', contact: '👤' })[x.kind] || '' };
}

export async function wacIn(env, co, cfg, body) {
  const now = Date.now(); let n = 0;
  for (const e of body.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {};
    if (v.metadata && cfg.pid && String(v.metadata.phone_number_id) !== String(cfg.pid)) continue;
    const names = Object.fromEntries((v.contacts || []).map((x) => [x.wa_id, x.profile && x.profile.name]));
    for (const m of v.messages || []) {   // a customer wrote
      const d = digits(m.from); if (!d) continue;
      const c = await convFor(env, co, d, names[m.from], now), a = await addMsg(env, co, cfg, c, m, 'in', null, now); if (!a) continue; n++;
      const who = await autoWho(env, co, c);
      await env.DB.prepare(`UPDATE ibx_conv SET wname=COALESCE(?, wname), phone=COALESCE(NULLIF(phone,''), ?), last_at=?, last_txt=?, last_dir='in', unread=COALESCE(unread,0)+1, done=0, hid=0, snz=NULL, ver=?, who=COALESCE(NULLIF(who,''), ?) WHERE co=? AND cid=?`)
        .bind(names[m.from] || null, d, a.at, a.last, now, who, co, c.cid).run();
    }
    for (const m of v.message_echoes || []) {   // sent from the WhatsApp Business app on the phone (Coexistence)
      const d = digits(m.to); if (!d) continue;
      const c = await convFor(env, co, d, null, now), a = await addMsg(env, co, cfg, c, m, 'out', '📱 Phone', now); if (!a) continue; n++;
      await env.DB.prepare(`UPDATE ibx_conv SET last_at=?, last_txt=?, last_dir='out', unread=0, ver=? WHERE co=? AND cid=?`).bind(a.at, a.last, now, co, c.cid).run();
    }
    for (const s of v.statuses || []) {   // sent / delivered / read / failed
      const ext = 'c:' + s.id;
      if (s.status === 'failed') {
        const er = (s.errors && s.errors[0]) || {}, msg = er.code === 131047 ? 'More than 24 h — answer from the app on the phone' : (er.error_data && er.error_data.details) || er.title || er.message || 'Not delivered';
        const r = await env.DB.prepare(`UPDATE ibx_msg SET st='err', err=? WHERE co=? AND ext=? RETURNING cid`).bind(String(msg).slice(0, 300), co, ext).first();
        if (r) await env.DB.prepare('UPDATE ibx_conv SET ver=? WHERE co=? AND cid=?').bind(now, co, r.cid).run();
      }
    }
  }
  await kvPut(env, `x:wac:seen:${co}`, { at: now, n });
  return n;
}
