// Builds dist/_worker.js: one Pages "advanced mode" worker that serves the
// static files from memory and the API, so deploys need no separate asset upload.
import { readFileSync, readdirSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', json: 'application/json' };
const files = {};
for (const f of readdirSync('public')) {
  const ext = f.split('.').pop();
  if (!TYPES[ext]) throw new Error('unsupported static file: ' + f);
  files['/' + f] = { t: TYPES[ext], b: readFileSync('public/' + f, 'utf8') };
}
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/.build', { recursive: true });
writeFileSync('dist/.build/entry.js', `
import { onRequest as security } from '../../functions/_middleware.js';
import { onRequest as api } from '../../functions/api/[[route]].js';
const FILES = ${JSON.stringify(files)};
function asset(path) {
  const f = FILES[path === '/' ? '/index.html' : path];
  if (!f) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  return new Response(f.b, { headers: { 'content-type': f.t, 'cache-control': path.endsWith('.html') || path === '/' ? 'no-cache' : 'public, max-age=300' } });
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const next = () => (url.pathname.startsWith('/api/') || url.pathname === '/api') ? api({ request, env, waitUntil: (p) => ctx.waitUntil(p) }) : asset(url.pathname);
    return security({ request, env, next });
  },
};
`);
await build({ entryPoints: ['dist/.build/entry.js'], bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile: 'dist/_worker.js', minify: true, legalComments: 'none' });
rmSync('dist/.build', { recursive: true, force: true });
console.log('dist/_worker.js built,', Object.keys(files).length, 'static files');
