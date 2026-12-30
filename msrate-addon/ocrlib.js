// 🔎 Reading scanned PDFs and photos (Finance · PDF to Excel). Tesseract.js 5.1.1 (Apache-2.0) runs in the user's browser.
// The two small scripts are in this bundle. The engine and the English/Arabic data (≈ 7.5 MB) are fetched once from the npm
// registry, checked against their published sha512 fingerprint, unpacked, and kept in KV (keys ocr:v5.1.1:*). Signed-in users only.
import TESS_MAIN from './tess.userscript';
import TESS_WORKER from './tessw.userscript';

const PK = {
  core: { url: 'https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-5.1.1.tgz', sri: 'KX3bYSU5iGcO1XJa+QGPbi+Zjo2qq6eBhNjSGR5E5q0JtzkoipJKOUQD7ph8kFyteCEfEQ0maWLu8MCXtvX5uQ==',
    files: { 'tesseract-core-simd-lstm.wasm.js': 'package/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js': 'package/tesseract-core-lstm.wasm.js' } },
  eng: { url: 'https://registry.npmjs.org/@tesseract.js-data/eng/-/eng-1.0.0.tgz', sri: 'mbTumm6KQPUHyzTPQaF3ObXYnx0SqqfV2nabqFVQBwD6Kl7PhGSLSzOlfFTWy0P3BjghaSKA2W9GB19Jk+ZcTg==',
    files: { 'eng.traineddata.gz': 'package/4.0.0_best_int/eng.traineddata.gz' } },
  ara: { url: 'https://registry.npmjs.org/@tesseract.js-data/ara/-/ara-1.0.0.tgz', sri: 'bB60Av6dsv9LRUrlaM6SgnAwjUpdbanw9Jf3mbhDCZAhX7Cp8u7YjI8EWfCvMhH3R2QJT/2EA8cijqPANOhwaA==',
    files: { 'ara.traineddata.gz': 'package/4.0.0_best_int/ara.traineddata.gz' } },
};
const OF = {}; for (const [k, p] of Object.entries(PK)) for (const f of Object.keys(p.files)) OF[f] = k;
const hdr = (f) => ({ 'Content-Type': f.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream', 'Cache-Control': 'private, max-age=2592000, immutable', 'X-Content-Type-Options': 'nosniff' });
const dec = (b) => { let s = ''; for (const c of b) { if (!c) break; s += String.fromCharCode(c); } return s; };
const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); };

async function fetchPkg(p) {
  const r = await fetch(p.url); if (!r.ok) throw new Error('npm ' + r.status); const tgz = await r.arrayBuffer();
  if (b64(await crypto.subtle.digest('SHA-512', tgz)) !== p.sri) throw new Error('fingerprint does not match');
  const tar = new Uint8Array(await new Response(new Response(tgz).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const want = Object.entries(p.files), out = {}; let o = 0;
  while (o + 512 <= tar.length) { const h = tar.subarray(o, o + 512); if (!h[0]) break;
    const nm = dec(h.subarray(0, 100)), pre = dec(h.subarray(345, 500)), full = pre ? pre + '/' + nm : nm, size = parseInt(dec(h.subarray(124, 136)).trim() || '0', 8), ty = h[156];
    const hit = want.find(([, path]) => path === full); if (hit && (ty === 48 || ty === 0)) out[hit[0]] = tar.slice(o + 512, o + 512 + size).buffer;
    o += 512 + Math.ceil(size / 512) * 512; }
  return out;
}
const busyPk = {};
export async function ocrFile(env, name) {
  name = String(name || '').replace(/^\/+/, '');
  if (name === 'tesseract.min.js') return new Response(TESS_MAIN, { headers: hdr(name) });
  if (name === 'worker.min.js') return new Response(TESS_WORKER, { headers: hdr(name) });
  const pk = OF[name]; if (!pk) return new Response('Not found', { status: 404 });
  const kv = env.MSRATE, key = (f) => 'ocr:v5.1.1:' + f;
  try { let buf = kv ? await kv.get(key(name), 'arrayBuffer') : null;
    if (!buf) { const got = await (busyPk[pk] = busyPk[pk] || fetchPkg(PK[pk]).finally(() => { delete busyPk[pk]; }));
      if (kv) for (const [f, b] of Object.entries(got)) await kv.put(key(f), b); buf = got[name]; }
    if (!buf) return new Response('Not found', { status: 404 });
    return new Response(buf, { headers: hdr(name) }); }
  catch (e) { return new Response('Could not load the scan reader: ' + (e.message || e), { status: 502, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
}
