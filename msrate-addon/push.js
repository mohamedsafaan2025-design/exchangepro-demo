import { corpExpiring, corpReviewDue, corpInactive } from './corpreg.js';
import { ccMorning } from './cc.js';
import { callsYesterday } from './calls.js';
import { ccxWeekly } from './ccx.js';
// ☀️ the admin's morning alert: at 8:00 (Kuwait) the minute timer builds a short summary of the Admin desk, keeps it
// in x:desk:am:<co>, and wakes the admin's phones with the system's own push (an empty signal, signed with the system's
// VAPID key). The phone then asks /api/changes, which adds the summary for an admin; the patched sw.js shows it.
import { adminApi } from './sched.js';

const kwNow = () => new Date(Date.now() + 3 * 3600e3);
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, v).run();

export async function vapidHeader(env, endpoint) {
  const V = JSON.parse((await kvGet(env, 'push:vapid')) || 'null'); if (!V || !V.jwk || !V.pub) return null;
  const key = await crypto.subtle.importKey('jwk', V.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://ms-rate.pages.dev' });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(head));
  return `vapid t=${head}.${b64u(sig)}, k=${V.pub}`;
}

// the text of the alert, from the same numbers as the Admin desk Overview
// 💬 Customer Care yesterday (Kuwait day): chats, messages, reply time per staff — only directions and times are read
export async function careYesterday(env, co) {
  const k = new Date(Date.now() + 3 * 3600e3), d0 = Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) - 3 * 3600e3, from = d0 - 864e5;
  const cfg = await env.DB.prepare(`SELECT v FROM kv WHERE k=?`).bind(`co:${co}:ibx:cfg`).first().then((r) => JSON.parse((r && r.v) || '{}')).catch(() => ({}));
  const sla = (+cfg.sla || 15) * 60e3;
  const { results } = await env.DB.prepare(`SELECT cid, dir, at, by FROM ibx_msg WHERE co=? AND at>=? AND at<? ORDER BY cid, at LIMIT 20000`).bind(co, from - 6 * 3600e3, d0).all();
  const R0 = results || []; let nIn = 0, nOut = 0; const chats = new Set(), per = {}, waitFrom = {}; let late = 0, rep = 0, sum = 0;
  for (const m of R0) {
    const inDay = m.at >= from;
    if (m.dir === 'in') { if (inDay) { nIn++; chats.add(m.cid); } if (waitFrom[m.cid] == null) waitFrom[m.cid] = m.at; continue; }
    if (inDay) nOut++;
    const w = waitFrom[m.cid]; delete waitFrom[m.cid];
    if (w == null || !inDay || !m.by) continue;
    const dt = m.at - w, o = (per[m.by] = per[m.by] || { n: 0, s: 0, late: 0 }); o.n++; o.s += dt; rep++; sum += dt; if (dt > sla) { o.late++; late++; }
  }
  if (!nIn && !nOut) return [];
  const mins = (ms) => (ms < 60e3 ? '<1' : Math.round(ms / 60e3)) + ' min';
  const L = [`💬 Customer Care yesterday: ${chats.size} chats · ${nIn} in / ${nOut} out${rep ? ` · reply ${mins(sum / rep)} avg` : ''}${late ? ` · ⏱ ${late} late` : ''}`];
  const top = Object.entries(per).sort((a, b) => b[1].n - a[1].n).slice(0, 5);
  if (top.length) L.push('👤 ' + top.map(([who, o]) => `${who} ${o.n} (${mins(o.s / o.n)}${o.late ? `, ${o.late} late` : ''})`).join(' · '));
  const open = await env.DB.prepare(`SELECT count(*) n FROM ibx_conv WHERE co=? AND done=0 AND last_dir='in' AND (hid IS NULL OR hid=0)`).bind(co).first().then((r) => (r && r.n) || 0).catch(() => 0);
  if (open) L.push(`📭 ${open} chats still waiting for a reply`);
  return L;
}
export async function deskSummary(env, co) {
  const me = { ok: true, edit: true, admin: true, perms: [], co, u: 'system', name: 'System' };
  const r = await adminApi(env, new Request('https://x/api/x/sched-admin/desk?v=overview'), new URL('https://x/api/x/sched-admin/desk?v=overview'), me, 'desk');
  if (r.status !== 200) return null;
  const j = await r.json(), A = j.approvals, L = [];
  if (A.n) L.push(`✅ ${A.n} waiting for your approval`);
  if (A.hr) L.push(`📥 ${A.hr} requests in HR`);
  if (j.notFilled.length) L.push(`⏰ ${j.notFilled.length} branch${j.notFilled.length > 1 ? 'es' : ''} not filled for tomorrow`);
  if (j.miss.length) L.push(`🕘 ${j.miss.length} not arrived yet`);
  if (j.late.length) L.push(`🕘 ${j.late.length} late today`);
  if (j.ended) L.push(`🪪 ${j.ended} document${j.ended > 1 ? 's' : ''} ended`); else if (j.docsN) L.push(`🪪 ${j.docsN} document${j.docsN > 1 ? 's' : ''} ending within 30 days`);
  try { const E = await corpExpiring(env, co, 30), ended = E.filter((x) => x.days < 0).length; if (ended) L.push(`🏢 ${ended} corporate document${ended > 1 ? 's' : ''} ended`); else if (E.length) L.push(`🏢 ${E.length} corporate document${E.length > 1 ? 's' : ''} ending within 30 days`); } catch (e) {}
  try { const QQ = JSON.parse((await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(`x:corp:q:${co}`).first('v')) || '[]'); const late = QQ.filter((q) => q.st === 'accepted' && (!q.pay || q.pay.st === 'due') && (!q.g || q.id === q.g) && Date.parse(q.stAt || q.at) < Date.now() - 864e5).length, hold = QQ.filter((q) => q.st === 'hold' && (!q.g || q.id === q.g)).length;
    if (late) L.push(`💳 ${late} corporate deal${late > 1 ? 's' : ''} not paid after a day`); if (hold) L.push(`✋ ${hold} quotation${hold > 1 ? 's' : ''} waiting for approval`); } catch (e) {}
  try { const Z = await corpInactive(env, co, 30); if (Z.length) L.push(`💤 ${Z.length} compan${Z.length > 1 ? 'ies' : 'y'} with no quotation for 30+ days`); } catch (e) {}
  try { const V = await corpReviewDue(env, co, 0); if (V.length) L.push(`🔁 ${V.length} compan${V.length > 1 ? 'ies' : 'y'} due for the yearly KYC review`); } catch (e) {}
  try { L.push(...await ccMorning(env, co)); } catch (e) {}
  try { L.push(...await careYesterday(env, co)); } catch (e) {}
  try { L.push(...await callsYesterday(env, co)); } catch (e) {}
  try { L.push(...await ccxWeekly(env, co)); } catch (e) {}
  return { t: L.length ? '☀️ Good morning · Admin desk' : '☀️ Good morning · all clear', b: L.length ? L.join('\n') : 'Nothing is waiting for you today.' };
}

export async function deskMorning(env) {
  const now = kwNow(), d = now.toISOString().slice(0, 10), h = now.getUTCHours();
  if (h < 8 || h >= 11) return;
  const rows = (await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE 'co:%:push:subs'").all()).results;
  for (const row of rows) {
    const co = row.k.split(':')[1], key = `x:desk:am:${co}`;
    let old = null; try { old = JSON.parse((await kvGet(env, key)) || 'null'); } catch (e) {}
    if (old && old.d === d) continue;
    await kvPut(env, key, JSON.stringify({ d, at: new Date().toISOString(), t: '', b: '' }));    // claim the day first: one alert even if two timers overlap
    const s = await deskSummary(env, co).catch(() => null); if (!s) continue;
    await kvPut(env, key, JSON.stringify({ d, at: new Date().toISOString(), ...s }));
    await pushAdmins(env, co);
  }
}

// wake the phones of the company's admins (the phone then reads /api/changes and shows what is new)
export async function pushAdmins(env, co, urgency = 'normal') {
  let users = [], subs = []; try { users = JSON.parse((await kvGet(env, `co:${co}:users`)) || '[]'); subs = JSON.parse((await kvGet(env, `co:${co}:push:subs`)) || '[]'); } catch (e) {}
  const admins = new Set(users.filter((u) => u && u.role === 'admin' && u.active !== false).map((u) => u.u));
  for (const s2 of subs.filter((x) => x && x.ep && admins.has(x.u))) {
    try { const auth = await vapidHeader(env, s2.ep); if (!auth) break;
      await fetch(s2.ep, { method: 'POST', headers: { Authorization: auth, TTL: '10800', Urgency: urgency, 'Content-Length': '0' } }); } catch (e) {}
  }
}

// /api/changes: an admin's phone also gets today's morning summary and the latest system-health alert
export async function addDesk(env, me, r, rh, health) {
  const now = kwNow().toISOString().slice(0, 10);
  let x = null; try { x = JSON.parse((await kvGet(env, `x:desk:am:${me.co}`)) || 'null'); } catch (e) {}
  const desk = x && x.d === now && x.t ? x : null;
  if (!desk && !health) return null;
  const j = await r.clone().json().catch(() => null); if (!j || typeof j !== 'object') return null;
  if (desk) j.desk = { at: desk.at, t: desk.t, b: desk.b };
  if (health) j.health = { at: health.at, t: health.t, b: health.b };
  rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding');
  return new Response(JSON.stringify(j), { status: 200, headers: rh });
}

// sw.js: show the morning summary (opens Admin desk). If sw.js changed and a piece no longer fits, it is served untouched.
const SW = [
  ['let list = [], alerts = [], ibx = [], late = null;', 'let list = [], alerts = [], ibx = [], late = null, desk = null, health = null;'],
  ['late = j.late || null; }', 'late = j.late || null; desk = j.desk || null; health = j.health || null; }'],
  ['  // market alerts first:', `  // 🩺 a part of the system stopped (MS Nextora add-on) — opens System health
  if (health && health.t && Date.parse(health.at) > (await num('/lastH'))) {
    await box.put('/lastH', new Response(String(Date.parse(health.at))));
    await note(health.t, { body: health.b, icon: '/icon-192.png', badge: '/icon-192.png', tag: 'msr-health', renotify: true, vibrate: [200, 80, 200], data: { url: '/health.html' } });
    if (!desk && !alerts.some(x => Date.parse(x.at) > Math.max(lastA, Date.now() - 30 * 60e3)) && !list.some(x => Date.parse(x.at) > last)) return;
  }
  // ☀️ the admin's morning summary (MS Nextora add-on)
  if (desk && desk.t && Date.parse(desk.at) > (await num('/lastD'))) {
    await box.put('/lastD', new Response(String(Date.parse(desk.at))));
    await note(desk.t, { body: desk.b, icon: '/icon-192.png', badge: '/icon-192.png', tag: 'msr-desk', renotify: true, vibrate: [150, 60, 150], data: { url: '/admindesk.html' } });
    if (!alerts.some(x => Date.parse(x.at) > Math.max(lastA, Date.now() - 30 * 60e3)) && !list.some(x => Date.parse(x.at) > last)) return;
  }
  // market alerts first:`],
];
export function patchSw(src) { let out = src; for (const [a, b] of SW) { if (out.split(a).length !== 2) return src; out = out.replace(a, b); } return out; }
