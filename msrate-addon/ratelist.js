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
  // 💰 PROFIT in KD for 10,000 … 50,000 KD (asked 23 Dec): one more column next to PROFIT (page only, not the WhatsApp picture)
  ['function profitCell(c, t, rows){', 'function profitCell(c, t, rows){ return KXNUM(KXPF0(c, t, rows)) + KXPKD(c, t, rows); }\nfunction KXPF0(c, t, rows){'],
  [".concat(pf ? ['.9fr', '.8fr'] : [],", ".concat(pf ? ['.9fr', '.8fr'].concat(post ? [] : ['.95fr']) : [],"],
  ["${pf ? '<div class=\"hp\">COST</div><div class=\"hp\">PROFIT</div>' : ''}", "${pf ? '<div class=\"hp\">COST</div>' + KXHEAD(post) : ''}"],
  // the WhatsApp picture: a number too long for its cell is made smaller so it stays in its column
  ["    const body = node.querySelector('.p-body'), fit = node.querySelector('.p-fit');", "    try { KXFIT(node); } catch (x) {}\n    const body = node.querySelector('.p-body'), fit = node.querySelector('.p-fit');"],
  ["const w = document.createElement('div'); w.innerHTML = profitCell(c, tmp, costRows()); old.replaceWith(w.firstElementChild);",
   "const w = document.createElement('div'); w.innerHTML = profitCell(c, tmp, costRows()); const nx = old.nextElementSibling; old.replaceWith(w.firstElementChild); if (nx && nx.classList.contains('rl-pk') && w.firstElementChild) nx.replaceWith(w.firstElementChild);"],
];
export async function patchRatelist(html, env, co) {
  let out = html;
  // the page is saved with Windows line ends (\r\n): an anchor that spans lines is tried both ways
  for (let [a, b] of P) { if (a.includes('\n') && out.split(a).length !== 2) { a = a.split('\n').join('\r\n'); b = b.split('\n').join('\r\n'); } if (out.split(a).length !== 2) return html; out = out.replace(a, () => b); }
  const m = /<script nonce="([^"]+)"/.exec(out), nonce = m ? m[1] : '';
  if (!out.includes('</head>')) return html;
  const [off, rows] = await Promise.all([offList(env, co), offRows(env, co)]);
  const add = `<style${nonce ? ` nonce="${nonce}"` : ''}>
.rl-r.kx-off>*:not(.rl-ac){opacity:.38;filter:grayscale(1)}
/* 📱 phones: the page hides BEST / LOWEST competitor under 700px; show them inside each currency card, under PROFIT */
@media (max-width:700px){
  main .rl.bcx .rl-r > .rl-bc{display:flex!important;grid-column:1/-1;justify-content:center;flex-wrap:wrap;gap:4px 8px;border-top:1px dashed #e3e8f2;padding:6px 0 2px;margin-top:2px;min-width:0;white-space:normal}
  main .rl.bcx .rl-r > .rl-bc:empty{display:none!important}
  main .rl.bcx .rl-r > .rl-bc::before{content:"BEST";font:800 9.5px Cairo,Tahoma,sans-serif;letter-spacing:.5px;color:#a16207;align-self:center}
  main .rl.bcx .rl-r > .rl-bc + .rl-bc::before{content:"LOWEST";color:#b91c1c}
  main .rl.bcx .rl-r > .rl-bc .vv{flex-direction:row;align-items:baseline;gap:6px}
  main .rl.bcx .rl-r > .rl-bc .co{min-width:0;height:20px;font-size:10px}
  main .rl.bcx .rl-r > .rl-bc .dash{color:#94a3b8}
}
@media (max-width:520px){ main .rl.bcx .rl-r > .rl-bc{grid-column:span 2} main .rl.bcx .rl-r > .rl-bc .vv{flex-direction:column;align-items:center;gap:0;flex-basis:100%} main .rl.bcx .rl-r > .rl-bc .v{font-size:14px} }
.kxsw{position:relative;padding:0!important;border:1px solid #bbf7d0!important;background:#f0fdf4!important;cursor:pointer;border-radius:8px}
.kxsw b{position:absolute;left:50%;top:50%;width:24px;height:13px;margin:-6.5px 0 0 -12px;border-radius:99px;background:#16a34a;transition:background .15s}
.kxsw b::after{content:"";position:absolute;top:2px;left:13px;width:9px;height:9px;border-radius:50%;background:#fff;transition:left .15s}
.kxsw.off{border-color:#e2e8f0!important;background:#f8fafc!important}
.kxsw.off b{background:#cbd5e1} .kxsw.off b::after{left:2px}
.kxsw:disabled{opacity:.6;cursor:wait}
.rl-c .kxsw{display:inline-block;vertical-align:middle;width:34px;height:20px;margin-inline-start:6px;opacity:1!important;filter:none!important}
.rl-r.kx-off .rl-c .kxsw{opacity:1}
.rl-ac:has(.kxsw){flex-wrap:nowrap!important;gap:3px!important} .rl-ac:has(.kxsw) button{min-width:27px!important;padding:0 2px!important}
/* 💰 PROFIT KD column */
main .rl.pf:not(.bcx) .rl-h,main .rl.pf:not(.bcx) .rl-r{grid-template-columns:minmax(0,1.7fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,.65fr) minmax(0,.95fr) minmax(0,.85fr) minmax(0,.95fr)}
main .rl.pf.act:not(.bcx) .rl-h,main .rl.pf.act:not(.bcx) .rl-r{grid-template-columns:minmax(0,1.7fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,.65fr) minmax(0,.95fr) minmax(0,.85fr) minmax(0,.95fr) minmax(0,.85fr)}
.rl-h .kxpkh{display:flex;flex-direction:column;align-items:center;gap:2px;line-height:1.1}
.rl-h .kxpkh select{font:800 10.5px Cairo,Tahoma,sans-serif;color:#0c1d55;background:#e7f6ec;border:0;border-radius:6px;padding:1px 2px;cursor:pointer;max-width:100%}
.rl-pk small{white-space:nowrap}
/* WhatsApp picture: Per FC (PROFIT per 1M) and / or Per KD (PROFIT KD), chosen next to "Profit in WhatsApp" */
body:not(.kx-wkd) .post .rl-pk,body:not(.kx-wkd) .pt-r .p .rl-pk,body:not(.kx-wkd) .pc-pf .rl-pk{display:none!important}
body:not(.kx-wfc) .post .rl-p:not(.rl-pk),body:not(.kx-wfc) .pt-r .p .rl-p:not(.rl-pk),body:not(.kx-wfc) .pc-pf .rl-p:not(.rl-pk){display:none!important}
body.kx-wkd.kx-wfc .post .rl.pf .rl-h,body.kx-wkd.kx-wfc .post .rl.pf .rl-r{grid-template-columns:minmax(0,2.1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,.7fr) minmax(0,1.05fr) minmax(0,1fr) minmax(0,1.05fr)}
.post .rl-pk small{white-space:nowrap}
.post .rl-co b{font-size:21px!important} .post .rl-co small{font-size:12.5px!important}
.post .rl-p b,.post .rl-co b,.post .rl-f,.post .rl-t{font-variant-numeric:tabular-nums}
.kxpfo{display:inline-flex;gap:4px;margin-inline-start:6px;vertical-align:middle}
.kxpfo label{display:inline-flex;align-items:center;gap:4px;padding:4px 9px;border:1px solid #cfe9d8;border-radius:8px;background:#f3fbf6;font:700 12px Cairo,Tahoma,sans-serif;color:#1f5133;cursor:pointer;user-select:none}
.kxpfo label:has(input:checked){background:#dcf5e5;border-color:#7cd39c}
.kxpfo input{margin:0;accent-color:#16a34a}
.kxpfo.dim{opacity:.45}
@media (max-width:700px){
  main .rl.pf.pf .rl-h,main .rl.pf.pf .rl-r{grid-template-columns:minmax(0,1.2fr) minmax(0,.85fr) minmax(0,.85fr) minmax(0,.85fr) minmax(0,.5fr) minmax(0,.85fr) minmax(0,.8fr) minmax(0,.85fr)}
}
@media (max-width:520px){
  main .rl.pf.pf .rl-h,main .rl.pf.pf .rl-r{grid-template-columns:repeat(4,minmax(0,1fr))}
  main .rl.pf .rl-r > .rl-pk{grid-column:span 4}
  main .rl.pf .rl-r > .rl-pk::before{content:"PROFIT / " attr(data-amt) " KD"}
}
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
// 💰 PROFIT in KD when the customer sends 10,000 … 50,000 KD — same idea as PROFIT per 1M, for Unlimited rates
//    profit = amount × (1 − our rate ÷ our cost rate); commission not counted; slab lines → — (see PROFIT)
var KXAMTS = [10000, 20000, 30000, 40000, 50000];
function KXAMT(){ var v = +localStorage.getItem('kx-pkd'); return KXAMTS.indexOf(v) >= 0 ? v : 10000; }
function KXPKH(){ var a = KXAMT(); return '<div class="hp kxpkh">PROFIT KD<select id="kxPkd" title="Profit when customers send this much KD">' + KXAMTS.map(function (v) { return '<option value="' + v + '"' + (v === a ? ' selected' : '') + '>' + v.toLocaleString('en-US') + ' KD</option>'; }).join('') + '</select></div>'; }
// profit numbers, one tidy style: 100 and more → no decimals (1,053), 10–99 → 2 (41.13), under 10 → 3 (0.535)
function KXFN(p){ var a = Math.abs(p), d = a >= 99.995 ? 0 : a >= 9.9995 ? 2 : 3; return (p > 0 ? '+' : p < 0 ? '−' : '') + a.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
function KXNUM(h){ return String(h).replace(/(<b class="[^"]*">)([+-]?)([0-9,]+(?:[.][0-9]+)?)<[/]b>/, function (m, o, s, n) { var v = +n.replace(/,/g, '') * (s === '-' ? -1 : 1); return isFinite(v) ? o + KXFN(v) + '</b>' : m; }); }
function KXFIT(node){
  var px = function (el) { return parseFloat(getComputedStyle(el).fontSize); };
  // the width the text really takes (a block label is as wide as its cell, its words are not)
  var W = function (el) { var r = document.createRange(); r.selectNodeContents(el); var b = el.getBoundingClientRect(), k = el.offsetWidth ? b.width / el.offsetWidth : 1; return r.getBoundingClientRect().width / (k || 1); };
  // the cell's own words only: a label under the number (a block <small>) is as wide as the cell and must not count
  var TW = function (c) { var k = c.offsetWidth ? c.getBoundingClientRect().width / c.offsetWidth : 1, m = 0;
    [].slice.call(c.childNodes).forEach(function (n) { if (n.nodeType === 3 ? !n.textContent.trim() : (n.nodeType !== 1 || getComputedStyle(n).display === 'block')) return;
      var r = document.createRange(); r.selectNodeContents(n); m = Math.max(m, r.getBoundingClientRect().width / (k || 1)); }); return m; };
  node.querySelectorAll('.rl-r > div:not(:first-child):not(.rl-cm), .pt-r > div:not(.a):not(.f), .pt-r .p > div, .pc-pf > div, .pc-v .ft span').forEach(function (c) {
    var cs = getComputedStyle(c), room = c.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2; if (room <= 0) return;
    for (var i = 0; i < 14; i++) {
      // the widest piece: a number (b) → smaller, down to 60%; a label (small) → down to 9px; the cell's own text → down to 60%
      var kids = [].slice.call(c.querySelectorAll('b, small')), wide = null, ww = 0;
      kids.forEach(function (k) { var w = W(k); if (w > ww) { ww = w; wide = k; } });
      if (wide && ww > room) {
        var lo = wide.tagName === 'B' ? (wide.dataset.kx0 || (wide.dataset.kx0 = px(wide))) * .6 : 9; if (px(wide) <= lo) break;
        wide.style.whiteSpace = 'nowrap'; wide.style.fontSize = Math.max(lo, px(wide) * .92).toFixed(1) + 'px'; continue;
      }
      if (TW(c) > room + 2 && !c.querySelector('.slr, .br, em')) { var m = c.dataset.kx0 || (c.dataset.kx0 = px(c)); if (px(c) <= m * .6) break; c.style.fontSize = (px(c) * .92).toFixed(1) + 'px'; continue; }
      break;
    }
  });
}
function KXPKV(r, a){ var p = r * a, cls = p < -0.005 ? 'neg' : p > 0.005 ? 'pos' : ''; return '<b class="' + cls + '">' + KXFN(p) + '</b><small>per ' + a.toLocaleString('en-US') + ' KD</small>'; }
function KXPKD(c, t, rows){
  var a = KXAMT(), dash = function (why) { return '<div class="rl-p rl-pk" data-amt="' + a.toLocaleString('en-US') + '"><em class="dash" title="' + why + '">—</em></div>'; };
  if (NO_PROFIT_AG.test(String(t.agent || ''))) return dash('No profit / loss for ' + String(t.agent).replace(/"/g, ''));
  if (isFinite(num(t.upTo))) return dash('Slab line: see PROFIT (at the slab amount)');
  var o = costOf(c, t, rows), sell = perKwd(t);
  if (!o || !(o.kd > 0) || !isFinite(sell)) return dash('No cost for this currency and agent on this device');
  var r = 1 - sell / o.kd;
  return '<div class="rl-p rl-pk" data-r="' + r + '" data-amt="' + a.toLocaleString('en-US') + '" title="' + ('Customer sends ' + a.toLocaleString('en-US') + ' KD = ' + fN(a * sell) + ' ' + c.cur + ' · our cost for it ' + f3(a * sell / o.kd) + ' KD (cost rate ' + fN(o.kd) + ') · commission not counted').replace(/"/g, '') + '">' + KXPKV(r, a) + '</div>';
}
// header: on the page PROFIT + PROFIT KD (with the amount list); in the WhatsApp picture the ones ticked
function KXHEAD(post){
  if (!post) return '<div class="hp">PROFIT</div>' + KXPKH();
  var o = KXPFO(); return (o.fc ? '<div class="hp">PROFIT</div>' : '') + (o.kd ? '<div class="hp">PROFIT KD</div>' : '');
}
function KXPFO(){ var fc = localStorage.getItem('kx-wfc') !== '0', kd = localStorage.getItem('kx-wkd') === '1'; if (!fc && !kd) fc = true; return { fc: fc, kd: kd }; }
function KXPFB(){ var o = KXPFO(); document.body.classList.toggle('kx-wfc', o.fc); document.body.classList.toggle('kx-wkd', o.kd); }
// the two boxes next to "Profit in WhatsApp" (shown with it; faded until it is ticked)
function KXPFUI(){
  var sel = document.getElementById('pfSel'); if (!sel || document.getElementById('kxPfo')) return; KXPFB();
  var o = KXPFO(), w = document.createElement('span'); w.id = 'kxPfo'; w.className = 'kxpfo';
  w.innerHTML = '<label title="Profit per 1,000,000 of the currency (the PROFIT column)"><input type="checkbox" id="kxWfc"' + (o.fc ? ' checked' : '') + '> Per FC</label>'
              + '<label title="Profit when customers send the KD amount chosen in PROFIT KD"><input type="checkbox" id="kxWkd"' + (o.kd ? ' checked' : '') + '> Per KD</label>';
  sel.after(w);
  var sync = function () { var cb = document.getElementById('pfShare'); w.hidden = sel.hidden; w.classList.toggle('dim', !(cb && cb.checked)); };
  new MutationObserver(sync).observe(sel, { attributes: true, attributeFilter: ['hidden'] }); sync();
  document.addEventListener('change', function (e) {
    var id = e.target && e.target.id; if (id === 'pfShare') return sync();
    if (id !== 'kxWfc' && id !== 'kxWkd') return;
    var a = document.getElementById('kxWfc'), b = document.getElementById('kxWkd');
    if (!a.checked && !b.checked) (id === 'kxWfc' ? b : a).checked = true;   // at least one
    localStorage.setItem('kx-wfc', a.checked ? '1' : '0'); localStorage.setItem('kx-wkd', b.checked ? '1' : '0'); KXPFB();
    var cb = document.getElementById('pfShare'); if (cb && !cb.checked) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); }
    try { var dzs = document.getElementById('dzs'); if (dzs && !dzs.hidden && typeof makePost === 'function') makePost(); } catch (x) {}
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', KXPFUI); else KXPFUI();
document.addEventListener('change', function (e) {
  if (!e.target || e.target.id !== 'kxPkd') return;
  var a = +e.target.value; localStorage.setItem('kx-pkd', String(a));
  document.querySelectorAll('.rl-pk').forEach(function (el) { el.dataset.amt = a.toLocaleString('en-US'); if (el.dataset.r != null) el.innerHTML = KXPKV(+el.dataset.r, a); });
});
document.addEventListener('click', function (e) { if (e.target && e.target.id === 'kxPkd') e.stopPropagation(); }, true);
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
