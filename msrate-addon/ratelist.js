// 📋 Rate list: Active / Inactive per currency (asked 21 Dec). An inactive currency stays in the list (faded) and can be switched
// back on; the WhatsApp picture (all three looks) only takes the active ones. Kept in the add-on: kv x:rl:off:<co> → ["PHP", …]
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
export async function offList(env, co) { try { const a = JSON.parse((await kvGet(env, `x:rl:off:${co}`)) || '[]'); return Array.isArray(a) ? a.filter((x) => /^[A-Z]{3}$/.test(x)) : []; } catch (e) { return []; } }

export async function rlOffApi(req, env, me) {
  if (req.method === 'GET') return J({ off: await offList(env, me.co) });
  if (!me.admin && !(me.perms || []).includes('ratelist.edit')) return J({ error: 'No permission to edit the rate list' }, 403);
  const b = await req.json().catch(() => ({})), cur = String(b.cur || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) return J({ error: 'Bad currency' }, 400);
  const s = new Set(await offList(env, me.co)); if (b.off) s.add(cur); else s.delete(cur);
  const off = [...s].sort();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(`x:rl:off:${me.co}`, JSON.stringify(off)),
    env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(`x:rl:offlog:${me.co}`, JSON.stringify({ cur, off: !!b.off, by: me.name || me.u, at: new Date().toISOString() })),
  ]);
  return J({ ok: true, off });
}

// the changes to the page; if the page changed and one piece is not found, the page is served as it is
const P = [
  // the WhatsApp picture: active currencies only
  ["rlHTML(doc.list, true) : dz === 'table' ? postTableHTML(doc.list) : postCardsHTML(doc.list, dz === 'dark')",
   "rlHTML(KXA(), true) : dz === 'table' ? postTableHTML(KXA()) : postCardsHTML(KXA(), dz === 'dark')"],
  // the switch on the first row of each currency (users who may edit the list)
  ['const acts = act ? `<div class="rl-ac">${ed ?', 'const acts = act ? `<div class="rl-ac">${ed && ti === 0 ? KXSW(c.cur) : ""}${ed ?'],
  // an inactive currency is faded on the page
  ["const rid = gi + ',' + ti, cls = `rl-r ${gi % 2 ? 'g1' : ''}", "const rid = gi + ',' + ti, cls = `rl-r ${!post && KXOFF.has(c.cur) ? 'kx-off' : ''} ${gi % 2 ? 'g1' : ''}"],
];
export async function patchRatelist(html, env, co) {
  let out = html;
  for (const [a, b] of P) { if (out.split(a).length !== 2) return html; out = out.replace(a, b); }
  const m = /<script nonce="([^"]+)"/.exec(out), nonce = m ? m[1] : '';
  if (!out.includes('</head>')) return html;
  const off = await offList(env, co);
  const add = `<style${nonce ? ` nonce="${nonce}"` : ''}>
.rl-r.kx-off>*:not(.rl-ac){opacity:.38;filter:grayscale(1)}
.rl-ac .kxsw{position:relative;padding:0!important;border:1px solid #bbf7d0!important;background:#f0fdf4!important}
.rl-ac .kxsw b{position:absolute;left:50%;top:50%;width:24px;height:13px;margin:-6.5px 0 0 -12px;border-radius:99px;background:#16a34a;transition:background .15s}
.rl-ac .kxsw b::after{content:"";position:absolute;top:2px;left:13px;width:9px;height:9px;border-radius:50%;background:#fff;transition:left .15s}
.rl-ac .kxsw.off{border-color:#e2e8f0!important;background:#f8fafc!important}
.rl-ac .kxsw.off b{background:#cbd5e1} .rl-ac .kxsw.off b::after{left:2px}
.rl-ac .kxsw:disabled{opacity:.6;cursor:wait}
.rl-ac:has(.kxsw){flex-wrap:nowrap!important;gap:3px!important} .rl-ac:has(.kxsw) button{min-width:27px!important;padding:0 2px!important}
</style>
<script${nonce ? ` nonce="${nonce}"` : ''}>
window.KXOFF = new Set(${JSON.stringify(off)});
function KXA(){ return (doc.list || []).filter(function (c) { return !KXOFF.has(c.cur); }); }
function KXSW(cur){ var off = KXOFF.has(cur); return '<button type="button" class="kxsw' + (off ? ' off' : '') + '" data-kxsw="' + cur + '" title="' + (off ? 'Inactive: not in the WhatsApp picture. Press to make it active' : 'Active: in the WhatsApp picture. Press to make it inactive') + '" aria-label="' + (off ? 'Inactive' : 'Active') + '"><b></b></button>'; }
document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('[data-kxsw]'); if (!b) return; e.preventDefault(); e.stopPropagation();
  var cur = b.dataset.kxsw, off = !KXOFF.has(cur); b.disabled = true;
  fetch('/api/x/rl-off', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cur: cur, off: off }) })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
    .then(function (j) { window.KXOFF = new Set(j.off); try { renderList(); } catch (x) { location.reload(); } })
    .catch(function (x) { b.disabled = false; alert(x.message); });
}, true);
</script>
</head>`;
  return out.replace('</head>', add);
}
