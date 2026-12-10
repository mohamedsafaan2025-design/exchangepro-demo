// MS System v2 - API entry (Cloudflare Pages Functions)
import { routes, HttpError, fail, json, loadSession } from '../../lib/core.js';
import '../../lib/base.js';
import '../../lib/exchange.js';
import '../../lib/hr.js';
import '../../lib/inbox.js';
import '../../lib/reports.js';

// ---------- entry ----------
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const ctx = { req: request, env, url, co: env.CO || '1001', ip: request.headers.get('cf-connecting-ip') || '127.0.0.1', user: null };
  try {
    if (!env.DB) fail(500, 'قاعدة البيانات غير مربوطة (DB)');
    ctx.user = await loadSession(ctx);
    for (const r of routes) {
      if (r.method !== request.method) continue;
      const m = url.pathname.match(r.re);
      if (m) return await r.fn(ctx, Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)])));
    }
    fail(404, 'غير موجود');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    if (String(e.message).includes('no such table: v2_')) return json({ error: 'لم يتم تطبيق ترحيل قاعدة البيانات. شغّل: npm run db:local أو npm run db:remote' }, 500);
    console.error(e);
    return json({ error: 'خطأ في الخادم' }, 500);
  }
}
