import PC_JS from './pcpost.userscript';
import PC_ROW from './pcrow.userscript';
// 🏢 Al Muzaini rates sent in from a computer in Kuwait (their servers stopped answering from abroad, so the site's own reader fails).
//   POST /api/x/feed/muzaini  (header X-Feed-Key)  { rates: { INR: 294.5, ... } }   ← the reader script on the office computer
//   GET  /api/x/feed/muzaini-setup  (admin, signed in)                               → downloads that script with its key inside
//   the answer of GET /api/comp-rates gets the latest rates sent in (when fresh) and Al Muzaini marked as read
const FRESH = 20 * 60e3;
const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvSet = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, v).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const same = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

async function keyOf(env, make) {
  let k = await kvGet(env, 'x:feed:key:MUZAINI');
  if (!k && make) { const b = crypto.getRandomValues(new Uint8Array(24)); k = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); await kvSet(env, 'x:feed:key:MUZAINI', k); }
  return k;
}

const fromList = (list) => { const o = {}; for (const x of Array.isArray(list) ? list : []) if (x && x.currencyCode) o[x.currencyCode] = parseFloat(x.fcAmount); return o; };
// me = the signed-in person when it comes from a staff browser (no key needed then)
export async function feedIn(req, env, me) {
  if (req.method !== 'POST') return J({ error: 'POST only' }, 405);
  if (!me) { const key = await keyOf(env, false); if (!key || !same(req.headers.get('X-Feed-Key') || '', key)) return J({ error: 'Wrong key' }, 403); }
  const b = await req.json().catch(() => null), src = b && Array.isArray(b.list) ? fromList(b.list) : b && b.rates && typeof b.rates === 'object' ? b.rates : null;
  if (!src) return J({ error: 'No rates' }, 400);
  const rates = {};
  for (const [c, v] of Object.entries(src).slice(0, 80)) { const n = +v; if (/^[A-Z]{3}$/.test(c) && Number.isFinite(n) && n > 0 && n < 1e7) rates[c] = n; }
  if (!Object.keys(rates).length) return J({ error: 'No valid rates' }, 400);
  const at = new Date().toISOString();
  await kvSet(env, 'x:feed:MUZAINI', JSON.stringify({ rates, at, n: Object.keys(rates).length, from: me ? 'browser:' + (me.u || '') : 'office-pc' }));
  return J({ ok: true, n: Object.keys(rates).length, at });
}

// the comp-rates answer with Al Muzaini filled in from the office computer (only while what it sent is fresh)
export async function compRates(env, r) {
  let j; try { j = await r.clone().json(); } catch (e) { return null; }
  if (!j || typeof j.rates !== 'object' || !j.rates) return null;
  const raw = await kvGet(env, 'x:feed:MUZAINI'); let f = null; try { f = JSON.parse(raw || 'null'); } catch (e) {}
  if (f && f.rates && Date.now() - Date.parse(f.at) <= FRESH) {
    j.rates.MUZAINI = { ...f.rates };
    if (!Array.isArray(j.ok)) j.ok = [];
    if (!j.ok.includes('MUZAINI')) j.ok.push('MUZAINI');
    j.muzAt = f.at;
  }
  // a company that FAILED (not read now) keeps its old rates in the answer; drop them, so the best rate and the
  // "where others give more" count come from the companies read now (its column shows — until it reads again)
  if (Array.isArray(j.ok) && j.ok.length) { j.failedOut = []; for (const k of Object.keys(j.rates)) if (!j.ok.includes(k)) { delete j.rates[k]; j.failedOut.push(k); } }
  return j;
}

// 🔁 the site reads Al Muzaini by itself, like the other companies: tried at most once a minute (on the minute timer and
//    when someone opens the rates); Cloudflare runs it in the data center the request came through, so a request from
//    Kuwait can reach Al Muzaini even though their servers refuse other countries. Each try is logged (last 30).
export async function tryRead(env, colo, why) {
  const now = Date.now(), last = +(await kvGet(env, 'x:feed:tryAt')) || 0;
  if (now - last < 10 * 60e3) return;   // once every 10 minutes (each try waits up to 12 s while Al Muzaini refuses)
  await kvSet(env, 'x:feed:tryAt', String(now));
  const log = { at: new Date(now).toISOString(), colo: colo || '', why };
  try {
    const r = await fetch('https://cms.muzaini.com/api/CurrencyRate/GetCurrencyListAsync', { headers: { Origin: 'https://www.muzaini.com', Referer: 'https://www.muzaini.com/', 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(12000), cf: { cacheTtl: 0 } });
    log.status = r.status;
    const list = r.ok ? await r.json() : null, rates = {};
    for (const x of Array.isArray(list) ? list : []) { const n = parseFloat(x && x.fcAmount); if (x && /^[A-Z]{3}$/.test(x.currencyCode) && n > 0 && n < 1e7) rates[x.currencyCode] = n; }
    log.n = Object.keys(rates).length;
    if (log.n) await kvSet(env, 'x:feed:MUZAINI', JSON.stringify({ rates, at: new Date().toISOString(), n: log.n, from: 'site-' + (colo || '') }));
  } catch (e) { log.err = String(e && e.message || e).slice(0, 160); }
  let L = []; try { L = JSON.parse((await kvGet(env, 'x:feed:try')) || '[]'); } catch (e) {}
  L.unshift(log); await kvSet(env, 'x:feed:try', JSON.stringify(L.slice(0, 30)));
}

// 🖥 staff browsers in Kuwait: "do the rates need reading?" — yes when older than 100 s and no other browser took it in the last 40 s
export async function feedNeed(env) {
  const raw = await kvGet(env, 'x:feed:MUZAINI'); let f = null; try { f = JSON.parse(raw || 'null'); } catch (e) {}
  if (f && Date.now() - Date.parse(f.at) < 100e3) return J({ need: false });
  const now = Date.now(), cl = +(await kvGet(env, 'x:feed:claim')) || 0;
  if (now - cl < 40e3) return J({ need: false });
  await kvSet(env, 'x:feed:claim', String(now));
  return J({ need: true });
}
export async function feedLog(req, env, me) {
  const b = await req.json().catch(() => ({}));
  let L = []; try { L = JSON.parse((await kvGet(env, 'x:feed:try')) || '[]'); } catch (e) {}
  L.unshift({ at: new Date().toISOString(), colo: 'browser', who: me.u || '', why: 'browser', err: String(b.err || '').slice(0, 160), status: +b.status || 0 });
  await kvSet(env, 'x:feed:try', JSON.stringify(L.slice(0, 30)));
  return J({ ok: true });
}
// added to the end of ms.js (every page of the system): the browser helps read Al Muzaini
export const BROWSER_HELPER = `
;(function () { try {
  if (!window.fetch || !window.localStorage) return; var K = 'kx-muz-try', last = +localStorage.getItem(K) || 0; if (Date.now() - last < 90000) return; localStorage.setItem(K, String(Date.now()));
  var post = function (u, b) { return fetch(u, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); };
  setTimeout(function () {
    fetch('/api/x/feed/muzaini-need', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (n) {
      if (!n || !n.need) return; var st = 0;
      return fetch('https://cms.muzaini.com/api/CurrencyRate/GetCurrencyListAsync', { mode: 'cors', credentials: 'omit', cache: 'no-store' })
        .then(function (r) { st = r.status; if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (list) { return post('/api/x/feed/muzaini', { list: list }); })
        .catch(function (e) { var m = String(e && e.message || e);
          // is it the connection, or does Al Muzaini refuse other sites reading it (CORS)? an opaque answer = reachable
          return fetch('https://cms.muzaini.com/api/CurrencyRate/GetCurrencyListAsync', { mode: 'no-cors', credentials: 'omit', cache: 'no-store' })
            .then(function () { return 'reachable, other sites not allowed (CORS)'; }, function () { return 'no connection'; })
            .then(function (k) { return post('/api/x/feed/muzaini-log', { err: m + ' · ' + k, status: st }); }); });
    }).catch(function () {});
  }, 4000);
} catch (e) {} })();
`;

export async function feedSetup(env, origin) {
  const key = await keyOf(env, true);
  const ps = `
$ErrorActionPreference = 'Continue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$key  = '${key}'
$dest = '${origin}/api/x/feed/muzaini'
$src  = 'https://cms.muzaini.com/api/CurrencyRate/GetCurrencyListAsync'
Write-Host 'MS Rate - Al Muzaini reader. Keep this window open (it can be minimized).' -ForegroundColor Cyan
while ($true) {
  try {
    $list = Invoke-RestMethod -Uri $src -Headers @{ Origin = 'https://www.muzaini.com'; Referer = 'https://www.muzaini.com/' } -UserAgent 'Mozilla/5.0' -TimeoutSec 40
    $rates = @{}
    foreach ($x in @($list)) { $v = 0.0; if ([double]::TryParse([string]$x.fcAmount, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$v) -and $v -gt 0) { $rates[[string]$x.currencyCode] = $v } }
    if ($rates.Count -eq 0) { throw 'Al Muzaini sent no rates' }
    $body = @{ rates = $rates } | ConvertTo-Json -Compress
    $r = Invoke-RestMethod -Uri $dest -Method Post -Body $body -ContentType 'application/json' -Headers @{ 'X-Feed-Key' = $key } -TimeoutSec 40
    Write-Host ((Get-Date -Format 'HH:mm:ss') + '  sent ' + $r.n + ' currencies') -ForegroundColor Green
  } catch {
    Write-Host ((Get-Date -Format 'HH:mm:ss') + '  could not read or send: ' + $_.Exception.Message) -ForegroundColor Yellow
  }
  Start-Sleep -Seconds 120
}
`;
  const bat = `@echo off
title MS Rate - Al Muzaini reader
rem Reads Al Muzaini's public price list every 2 minutes and sends it to MS Rate.
rem Runs by itself after Windows starts (a copy is put in the Startup folder). To stop: close this window and delete
rem "ms-rate-muzaini.bat" from the Startup folder (Win+R, then shell:startup).
set "SU=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\ms-rate-muzaini.bat"
if /i not "%~f0"=="%SU%" copy /y "%~f0" "%SU%" >nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ((Get-Content -Raw -LiteralPath '%~f0') -split ('#'+'PS'+'#'))[1]"
exit /b
#PS#${ps}`;
  return new Response(bat.replace(/\r?\n/g, '\r\n'), { headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="ms-rate-muzaini.bat"', 'Cache-Control': 'no-store' } });
}

export async function feedStatus(env) {
  const raw = await kvGet(env, 'x:feed:MUZAINI'); let f = null; try { f = JSON.parse(raw || 'null'); } catch (e) {}
  let L = []; try { L = JSON.parse((await kvGet(env, 'x:feed:try')) || '[]'); } catch (e) {}
  return J({ at: f ? f.at : null, from: f ? f.from || '' : '', n: f ? f.n : 0, fresh: !!(f && Date.now() - Date.parse(f.at) <= FRESH), rates: f ? f.rates : null, tries: L });
}

// 🏁 Competitors page: a company that FAILED this reading (Al Muzaini's site down, …) keeps its old figures on the device;
//    leave it out of the best rate, the 👑 lead count and the WhatsApp post, so the best comes from the next company read now
const CP = [
  ["const best = c => Math.max(...COMPS.map(x => rate(x.id, c)).filter(isFinite));",
   "const kxFailed = id => !!(st.live && st.live[id] && st.live[id].ok === false);\nconst best = c => Math.max(...COMPS.filter(x => !kxFailed(x.id)).map(x => rate(x.id, c)).filter(isFinite));"],
  ["const isBest = Math.abs(v - b) < 1e-9;", "const isBest = !kxFailed(x.id) && Math.abs(v - b) < 1e-9;"],
  ["COMPS.forEach(x => { if (Math.abs(rate(x.id, c) - b) < 1e-9)", "COMPS.forEach(x => { if (!kxFailed(x.id) && Math.abs(rate(x.id, c) - b) < 1e-9)"],
];
export function patchCompetitors(html) {
  let out = html;
  for (const [a, b] of CP) { if (out.split(a).length !== 2) return html; out = out.split(a).join(b); }   // the page changed: leave it as it is
  return out;
}

// 🎄 Rate Posts: more occasions in the list (the greeting line on the post: text, two emojis, two colours)
const PP = [["  { k:'weekend', i:'⭐', en:'Weekend special rates', ar:'أسعار مميزة لنهاية الأسبوع', c1:'#b45309', c2:'#7c2d12' },",
  "  { k:'weekend', i:'⭐', en:'Weekend special rates', ar:'أسعار مميزة لنهاية الأسبوع', c1:'#b45309', c2:'#7c2d12' },\n  { k:'christmas', i:'🎄', i2:'🎅', en:'Merry Christmas', ar:'عيد ميلاد مجيد', c1:'#b91c1c', c2:'#166534' },\n  { k:'xmasny', i:'🎄', i2:'🎆', en:'Merry Christmas & Happy New Year', ar:'عيد ميلاد مجيد وسنة سعيدة', c1:'#b91c1c', c2:'#1e1b4b' },"]];
// 📣 Rate Posts: a Publish button on every currency, the ticked ones at once, later / every day, by itself when the rate changes, history (pcpost.userscript + postcur.js)
PP.push(
  // ⏸ the rate list's switched-off currencies and agent rows don't count for the best From rate
  ["let doc; try { const r = await fetch('/api/ratelist', { cache: 'no-store', credentials: 'same-origin' }); if (!r.ok) throw 0; doc = await r.json(); }",
   "let doc, OFF = { off: [], rows: [] }; try { const r = await fetch('/api/ratelist', { cache: 'no-store', credentials: 'same-origin' }); if (!r.ok) throw 0; doc = await r.json(); try { const o = await fetch('/api/x/rl-off', { cache: 'no-store', credentials: 'same-origin' }); if (o.ok) OFF = await o.json(); } catch (e) {} }"],
  ["doc.list.forEach(c => (c.tiers || []).forEach(t => {\n    const r = num(t.from); if (!r) return;",
   "const offC = new Set(OFF.off || []), offT = new Set(OFF.rows || []), tk = (cur, t) => cur + '|' + String(t.agent || '').trim().toUpperCase() + '|' + String(t.upTo || '').trim();\n  doc.list.forEach(c => (c.tiers || []).forEach(t => {\n    const r = num(t.from); if (!r || offC.has(c.cur) || offT.has(tk(c.cur, t))) return;"],
  ['${wgBtn(c,i)}', '<span class="bt2">${wgBtn(c,i)}${socBtn1(c,i)}</span>'],
  ['function wgBtn(c,i){', PC_ROW + '\nfunction wgBtn(c,i){'],
  ['let SOC=null;', PC_JS + '\nlet SOC=null;'],
  ['</head>', '<style>.cur-item .soc1{flex:none;width:36px;height:36px;border:0;border-radius:10px;background:linear-gradient(135deg,#7c3aed,#db2777 55%,#f59e0b);color:#fff;font-size:17px;display:grid;place-items:center;cursor:pointer;box-shadow:0 2px 6px rgba(219,39,119,.3);padding:0} .cur-item .soc1:hover{filter:brightness(1.08)} .cur-item .bt2{display:contents} @media (max-width:700px){.cur-item .soc1{width:32px;height:32px;font-size:15px}} @media (max-width:560px){.cur-list .cur-item .bt2{display:flex;flex-direction:column;gap:4px;flex:none} .cur-list .cur-item .bt2 .wg-sp{display:none} .cur-list .cur-item .bt2 .wg,.cur-list .cur-item .bt2 .soc1{width:34px;height:28px;font-size:14px} .cur-list .cur-item .bt2 .wg svg{width:16px;height:16px} .cur-list .cur-item{gap:5px} .cur-list .cur-item .rt-in{width:64px!important;font-size:15px} .card .cur-head span{width:64px} .cur-list .cur-item img{width:20px;height:20px} .cur-list .cur-item .nm{min-width:0;word-break:normal;overflow-wrap:break-word;font-size:12px;line-height:1.25}} @media (max-width:380px){.cur-list .cur-item .rt-in{width:58px!important;font-size:14px} .card .cur-head span{width:58px} .cur-list .cur-item .nm{font-size:10px;letter-spacing:-.2px}} .cur-item .soc1{position:relative} .cur-item .soc1.rc::after,.cur-item .soc1.bd::after{content:\'\';position:absolute;top:3px;inset-inline-start:3px;width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 2px #fff} .cur-item .soc1.bd::after{background:#ef4444} .cur-item .soc1 .pca{position:absolute;bottom:-6px;inset-inline-end:-6px;font-size:11px;font-style:normal;background:#fff;border-radius:50%;width:17px;height:17px;display:grid;place-items:center;box-shadow:0 1px 3px rgba(0,0,0,.25)} .pc-m{border:0;border-radius:12px;background:linear-gradient(135deg,#7c3aed,#db2777 55%,#f59e0b);color:#fff;font:800 14px Cairo,Tahoma,sans-serif;padding:10px 14px;cursor:pointer} .pc-m:disabled{opacity:.5;cursor:default} .pc-th{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:8px} .pc-th img{width:100%;border-radius:8px;box-shadow:0 4px 12px rgba(12,29,85,.15)} .pc-th small{display:block;text-align:center;font:700 10.5px Cairo,sans-serif;color:#6b7590;margin-top:2px} .pc-seg{display:flex;gap:6px} .pc-seg button{flex:1;border:1.5px solid #dfe6f5;background:#fff;border-radius:11px;padding:9px;font:800 14px Cairo,Tahoma,sans-serif;color:#14214d;cursor:pointer} .pc-seg button.on{border-color:#7c3aed;background:#f5f0ff;color:#5b21b6} .pc-lt{display:flex;gap:10px;align-items:center;flex-wrap:wrap} .pc-lt input[type=datetime-local]{flex:1;min-width:190px;border:1.5px solid #dfe6f5;border-radius:11px;padding:8px 10px;font:700 14px Cairo,Tahoma,sans-serif;color:#14214d} .pc-lt label{font:800 13.5px Cairo,Tahoma,sans-serif;color:#14214d;display:flex;gap:6px;align-items:center} .pc-auto{display:flex;gap:10px;align-items:flex-start;border:1.5px dashed #c9b8f5;border-radius:12px;padding:9px 12px;font:800 13.5px Cairo,Tahoma,sans-serif;color:#14214d;cursor:pointer;background:#fbf9ff} .pc-auto.on{border-style:solid;border-color:#7c3aed;background:#f5f0ff} #pcM .pc-auto input{flex:none;width:18px;height:18px;margin:2px 0 0} #pcM .pc-auto span{flex:1;text-align:start;display:block} #pcM .pc-lt label input{width:16px;height:16px;margin:0} .pc-auto small{display:block;font:700 11.5px Cairo,sans-serif;color:#6b7590} .pc-h{display:flex;flex-direction:column;gap:4px} .pc-h>b{font:800 13px Cairo,sans-serif;color:#14214d} .pc-h>div{display:flex;justify-content:space-between;align-items:center;gap:8px;border-radius:9px;padding:6px 10px;background:#f4f7fd;font:700 12.5px Cairo,Tahoma,sans-serif;color:#14214d} .pc-h>div.bad{background:#fff5f5;color:#b91c1c} .pc-h>div small{font:700 11px Cairo,sans-serif;color:#6b7590;text-align:end} .pc-h button{border:0;background:#fee2e2;color:#b91c1c;border-radius:8px;width:26px;height:26px;cursor:pointer;font-weight:800}</style>\n</head>'],
);
export function patchPosts(html) {
  let out = html;
  for (let [a, b] of PP) { if (out.split(a).length !== 2) { a = a.split('\n').join('\r\n'); b = b.split('\n').join('\r\n'); } if (out.split(a).length !== 2) return html; out = out.split(a).join(b); }
  return out;
}
