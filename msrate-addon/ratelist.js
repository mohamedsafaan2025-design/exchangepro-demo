// 📋 Rate list: Active / Inactive per currency (asked 21 Dec). An inactive currency stays in the list (faded) and can be switched
// back on; the WhatsApp picture (all three looks) only takes the active ones. Kept in the add-on: kv x:rl:off:<co> → ["PHP", …]
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
export async function offList(env, co) { try { const a = JSON.parse((await kvGet(env, `x:rl:off:${co}`)) || '[]'); return Array.isArray(a) ? a.filter((x) => /^[A-Z]{3}$/.test(x)) : []; } catch (e) { return []; } }
// one agent row = "CUR|AGENT|UPTO" (agent in capitals, like the list's own change keys)
const TK = /^[A-Z]{3}\|[^|]{0,120}\|[0-9.,]{0,15}$/;
export async function offRows(env, co) { try { const a = JSON.parse((await kvGet(env, `x:rl:offt:${co}`)) || '[]'); return Array.isArray(a) ? a.filter((x) => TK.test(x)) : []; } catch (e) { return []; } }

export async function rlOffApi(req, env, me) {
  if (req.method === 'GET') return J({ off: await offList(env, me.co), rows: await offRows(env, me.co) });
  if (!me.admin && !(me.perms || []).includes('ratelist.edit')) return J({ error: 'No permission to edit the rate list' }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.row != null) {   // one agent row
    const k = String(b.row); if (!TK.test(k)) return J({ error: 'Bad row' }, 400);
    const s = new Set(await offRows(env, me.co)); if (b.off) s.add(k); else s.delete(k);
    const rows = [...s].sort().slice(0, 500);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(`x:rl:offt:${me.co}`, JSON.stringify(rows)),
      env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(`x:rl:offlog:${me.co}`, JSON.stringify({ row: k, off: !!b.off, by: me.name || me.u, at: new Date().toISOString() })),
    ]);
    return J({ ok: true, off: await offList(env, me.co), rows });
  }
  const cur = String(b.cur || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) return J({ error: 'Bad currency' }, 400);
  const s = new Set(await offList(env, me.co)); if (b.off) s.add(cur); else s.delete(cur);
  const off = [...s].sort();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(`x:rl:off:${me.co}`, JSON.stringify(off)),
    env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(`x:rl:offlog:${me.co}`, JSON.stringify({ cur, off: !!b.off, by: me.name || me.u, at: new Date().toISOString() })),
  ]);
  return J({ ok: true, off, rows: await offRows(env, me.co) });
}

// the changes to the page; if the page changed and one piece is not found, the page is served as it is
const P = [
  // the WhatsApp picture: active currencies only
  ["rlHTML(doc.list, true) : dz === 'table' ? postTableHTML(doc.list) : postCardsHTML(doc.list, dz === 'dark')",
   "rlHTML(KXA(), true) : dz === 'table' ? postTableHTML(KXA()) : postCardsHTML(KXA(), dz === 'dark')"],
  // the switch on the first row of each currency (users who may edit the list)
  ['const acts = act ? `<div class="rl-ac">${ed ?', 'const acts = act ? `<div class="rl-ac">${ed ? KXSWT(c.cur, t) : ""}${ed ?'],
  // one switch per row (in Action) is enough (asked 21 Dec); the old whole-currency switch shows only if a currency was switched off with it, to switch it back on
  ["<b>${esc(c.cur)}${post ? '' : ageHTML(c.cur)}</b>", "<b>${esc(c.cur)}${post ? '' : ageHTML(c.cur)}${!post && ed && KXOFF.has(c.cur) ? KXSW(c.cur) : ''}</b>"],
  // an inactive currency is faded on the page
  ["const rid = gi + ',' + ti, cls = `rl-r ${gi % 2 ? 'g1' : ''}", "const rid = gi + ',' + ti, cls = `rl-r ${!post && KXON(c.cur, t) ? '' : !post ? 'kx-off' : ''} ${gi % 2 ? 'g1' : ''}"],
  // 🛡 the check before saving also looks at the competitors (asked 23 Dec)
  ['  return out;\n}\nasync function rlSave(list){', '  try { KXCOMP(list, old, k, out); } catch (e) {}\n  return out;\n}\nasync function rlSave(list){'],
];
export async function patchRatelist(html, env, co) {
  let out = html;
  for (const [a, b] of P) { if (out.split(a).length !== 2) return html; out = out.replace(a, b); }
  const m = /<script nonce="([^"]+)"/.exec(out), nonce = m ? m[1] : '';
  if (!out.includes('</head>')) return html;
  const [off, rows] = await Promise.all([offList(env, co), offRows(env, co)]);
  const add = `<style${nonce ? ` nonce="${nonce}"` : ''}>
.rl-r.kx-off>*:not(.rl-ac){opacity:.38;filter:grayscale(1)}
.kxsw{position:relative;padding:0!important;border:1px solid #bbf7d0!important;background:#f0fdf4!important;cursor:pointer;border-radius:8px}
.kxsw b{position:absolute;left:50%;top:50%;width:24px;height:13px;margin:-6.5px 0 0 -12px;border-radius:99px;background:#16a34a;transition:background .15s}
.kxsw b::after{content:"";position:absolute;top:2px;left:13px;width:9px;height:9px;border-radius:50%;background:#fff;transition:left .15s}
.kxsw.off{border-color:#e2e8f0!important;background:#f8fafc!important}
.kxsw.off b{background:#cbd5e1} .kxsw.off b::after{left:2px}
.kxsw:disabled{opacity:.6;cursor:wait}
.rl-c .kxsw{display:inline-block;vertical-align:middle;width:34px;height:20px;margin-inline-start:6px;opacity:1!important;filter:none!important}
.rl-r.kx-off .rl-c .kxsw{opacity:1}
.rl-ac:has(.kxsw){flex-wrap:nowrap!important;gap:3px!important} .rl-ac:has(.kxsw) button{min-width:27px!important;padding:0 2px!important}
</style>
<script${nonce ? ` nonce="${nonce}"` : ''}>
window.KXOFF = new Set(${JSON.stringify(off)}); window.KXOFFT = new Set(${JSON.stringify(rows)});
function KXK(cur, t){ return cur + '|' + String(t.agent || '').trim().toUpperCase() + '|' + String(t.upTo || '').trim(); }
function KXON(cur, t){ return !KXOFF.has(cur) && !KXOFFT.has(KXK(cur, t)); }
// the WhatsApp picture: active currencies, and in them the active agent rows only (a currency with none left is left out)
function KXA(){ return (doc.list || []).filter(function (c) { return !KXOFF.has(c.cur); }).map(function (c) { return Object.assign({}, c, { tiers: (c.tiers || []).filter(function (t) { return !KXOFFT.has(KXK(c.cur, t)); }) }); }).filter(function (c) { return c.tiers.length; }); }
function KXSWT(cur, t){ var k = KXK(cur, t), off = KXOFFT.has(k), a = (t.agent || 'this row').replace(/"/g, ''); return '<button type="button" class="kxsw' + (off ? ' off' : '') + '" data-kxrow="' + k.replace(/"/g, '&quot;') + '" title="' + (off ? a + ': inactive, not in the WhatsApp picture. Press to make it active' : a + ': active. Press to make it inactive') + '" aria-label="' + (off ? 'Inactive' : 'Active') + '"><b></b></button>'; }
function KXSW(cur){ var off = KXOFF.has(cur); return '<button type="button" class="kxsw' + (off ? ' off' : '') + '" data-kxsw="' + cur + '" title="' + (off ? 'Inactive: not in the WhatsApp picture. Press to make it active' : 'Active: in the WhatsApp picture. Press to make it inactive') + '" aria-label="' + (off ? 'Inactive' : 'Active') + '"><b></b></button>'; }
// 🛡 a changed currency whose best rate sits more than 1% from the best competitor asks first:
//    above them = giving away margin, below them = customers may go elsewhere
function KXCOMP(list, old, k, out){
  if (typeof bestOf !== 'function' || !compRates) return;
  (list || []).forEach(function (c) {
    var tiers = (c.tiers || []).filter(function (t) { return !NO_PROFIT_AG.test(String(t.agent || '')); });
    var changed = tiers.some(function (t) { var v = perKwd(t), w = old[k(c, t)]; return v > 0 && !(w > 0 && Math.abs(v / w - 1) < 1e-9); });
    if (!changed) return;
    var vs = tiers.map(function (t) { return perKwd(t); }).filter(function (v) { return isFinite(v) && v > 0; }); if (!vs.length) return;
    var ours = Math.max.apply(null, vs), b = bestOf(c.cur, false); if (!b || !(b.v > 0)) return;
    var d = ours / b.v - 1, who = (COMPN[b.id] || [b.id])[0] + ' ' + fN(b.v);
    if (d > 0.01) out.push('• ' + c.cur + ': ' + fN(ours) + ' is ' + (d * 100).toFixed(1) + '% above the best competitor (' + who + ') — giving away margin');
    else if (d < -0.01) out.push('• ' + c.cur + ': ' + fN(ours) + ' is ' + (-d * 100).toFixed(1) + '% below the best competitor (' + who + ') — customers may go elsewhere');
  });
}
document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('[data-kxsw],[data-kxrow]'); if (!b) return; e.preventDefault(); e.stopPropagation();
  var body = b.dataset.kxrow != null ? { row: b.dataset.kxrow, off: !KXOFFT.has(b.dataset.kxrow) } : { cur: b.dataset.kxsw, off: !KXOFF.has(b.dataset.kxsw) }; b.disabled = true;
  fetch('/api/x/rl-off', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
    .then(function (j) { window.KXOFF = new Set(j.off); window.KXOFFT = new Set(j.rows || []); try { renderList(); } catch (x) { location.reload(); } })
    .catch(function (x) { b.disabled = false; alert(x.message); });
}, true);
</script>
</head>`;
  return out.replace('</head>', add);
}
