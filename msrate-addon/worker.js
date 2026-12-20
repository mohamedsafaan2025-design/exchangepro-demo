/* ms-rate add-on — adds the "Staff list" screen (Team menu) to ms-rate without touching its code.
   Every request goes on, unchanged, to the ms-rate deployment that is live today (UPSTREAM), so the system keeps
   working exactly as before; this worker only:
     1) adds one menu entry to /ms.js (Team → Staff list); if ms.js changed and the patch no longer fits, ms.js is served untouched
     2) serves /staffinfo.html and /api/x/staffinfo (name, ID, branch, nationality, gender) to users ms-rate itself
        says are signed in as Admin or with the HR right.
   Roll back = redeploy/rollback ms-rate to the UPSTREAM deployment in Cloudflare. */
import PAGE from './staffinfo.html';

let UPSTREAM = 'edf44739.ms-rate.pages.dev';   // the ms-rate deployment live on 2026-12-20 (env UPSTREAM overrides, for local tests)

const PATCHES = [
  ["{ id: 'reports', href: 'reports.html'",
    "{ id: 'staffinfo', href: 'staffinfo.html', en: 'Staff list', short: 'Staff list', ic: '<circle cx=\"8\" cy=\"8\" r=\"3\"/><path d=\"M2.5 19c.5-3 2.7-4.8 5.5-4.8s5 1.8 5.5 4.8\"/><path d=\"M15 7h6M15 11h6M15 15h4\"/>' },\n    { id: 'reports', href: 'reports.html'"],
  ["incentive: 'staff', hr: 'staff',", "incentive: 'staff', hr: 'staff', staffinfo: 'staff',"],
  ["p.id === 'dash' || p.id === 'customers' || p.id === 'staff'", "p.id === 'staffinfo' ? (m.perms || []).includes('hr') : p.id === 'dash' || p.id === 'customers' || p.id === 'staff'"],
  ["['Team', ['staff', 'hr', 'incentive']]", "['Team', ['staff', 'hr', 'staffinfo', 'incentive']]"],
  ["'Staff incentive': 'حوافز الموظفين',", "'Staff incentive': 'حوافز الموظفين', 'Staff list': 'قائمة الموظفين',"],
];
function patchMs(src) {
  let out = src;
  for (const [a, b] of PATCHES) {
    if (out.split(a).length !== 2) return src;          // ms.js changed: serve it as it is
    out = out.replace(a, b);
  }
  return out;
}

async function pass(req, url) {
  const up = new URL(url.pathname + url.search, 'https://' + UPSTREAM);
  const h = new Headers(req.headers);
  h.set('X-Forwarded-Host', url.host);
  const ip = req.headers.get('CF-Connecting-IP');
  if (ip) { h.set('X-Forwarded-For', ip); h.set('X-Real-IP', ip); }
  const r = await fetch(up, { method: req.method, headers: h, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body, redirect: 'manual' });
  const rh = new Headers(r.headers);
  const loc = rh.get('Location');
  if (loc && loc.includes(UPSTREAM)) rh.set('Location', loc.split('https://' + UPSTREAM).join('https://' + url.host));
  const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (cookies.length) { rh.delete('Set-Cookie'); for (const c of cookies) rh.append('Set-Cookie', c.replace(/;\s*Domain=[^;]*/i, '')); }
  return { r, rh };
}

async function whoAmI(req) {
  const r = await fetch('https://' + UPSTREAM + '/api/me', { headers: { Cookie: req.headers.get('Cookie') || '', Accept: 'application/json' } });
  if (!r.ok) return null;
  const j = await r.json().catch(() => null);
  if (!j || !j.me) return null;
  const ok = j.me.role === 'admin' || (j.me.perms || []).includes('hr');
  return { ok, co: String(j.co || '1001'), u: j.me.u };
}

const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

async function staffData(env, co) {
  const [emps, br] = await Promise.all([
    env.DB.prepare(`SELECT e.id, e.code, e.name, e.br, e.job, e.ord, p.v prof FROM stf_emp e LEFT JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? AND e.act=1 ORDER BY e.ord, e.name`).bind(co).all(),
    env.DB.prepare(`SELECT v FROM kv WHERE k=?`).bind(`co:${co}:branches`).first(),
  ]);
  let branches = [];
  try { branches = JSON.parse(br?.v || '[]').filter((b) => b && b.id).map((b) => ({ id: b.id, name: b.name })); } catch (e) {}
  const items = emps.results.map((e) => {
    let p = {}; try { p = JSON.parse(e.prof || '{}') || {}; } catch (x) {}
    return { code: e.code || '', name: e.name || '', br: e.br || '', job: e.job || '', nat: String(p.nat || '').toUpperCase(), gender: p.gender || '' };
  });
  return { branches, items };
}

export default {
  async fetch(req, env) {
    if (env.UPSTREAM) UPSTREAM = env.UPSTREAM;
    const url = new URL(req.url);
    const path = url.pathname.toLowerCase();
    try {
      if (path === '/staffinfo' || path === '/staffinfo.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=staffinfo.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'same-origin' } });
      }
      if (path === '/api/x/staffinfo') {
        const me = await whoAmI(req);
        if (!me) return json({ error: 'Sign in again' }, 401);
        if (!me.ok) return json({ error: 'No permission' }, 403);
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        return json(await staffData(env, me.co));
      }
    } catch (e) {
      return json({ error: 'Staff list error' }, 500);
    }
    const { r, rh } = await pass(req, url);
    if (path === '/ms.js' && r.status === 200) {
      const src = await r.text();
      rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding');
      rh.set('Cache-Control', 'no-cache');
      return new Response(patchMs(src), { status: 200, headers: rh });
    }
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: rh });
  },
};
