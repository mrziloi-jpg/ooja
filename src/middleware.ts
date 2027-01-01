import { defineMiddleware } from 'astro:middleware';
import { getSessionUser } from '~/lib/auth';
import { startJobs } from '~/lib/jobs';

startJobs();

// Same rule as Astro's built-in checkOrigin (turned off in astro.config.mjs): a non-GET request must come from our own
// origin if it is form-like or has no content type. The one exception is the payment gateway's return POST.
const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];
const GATEWAY_RETURN = '/checkout/callback';

export const onRequest = defineMiddleware(async (ctx, next) => {
  const path = ctx.url.pathname;
  const method = ctx.request.method;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !(method === 'POST' && path === GATEWAY_RETURN)) {
    const type = ctx.request.headers.get('content-type');
    const formLike = !type || FORM_TYPES.some((f) => type.toLowerCase().includes(f));
    if (formLike && ctx.request.headers.get('origin') !== ctx.url.origin) {
      return new Response(`Cross-site ${method} form submissions are forbidden`, { status: 403 });
    }
  }
  // Static assets never need a session lookup.
  if (path.startsWith('/_astro/') || path.startsWith('/fonts/') || path.startsWith('/media/')) return next();

  ctx.locals.user = await getSessionUser(ctx.cookies);

  if (path.startsWith('/admin') || path.startsWith('/api/admin')) {
    if (!ctx.locals.user) return ctx.redirect(`/login?next=${encodeURIComponent(path)}`);
    if (ctx.locals.user.role !== 'admin') return new Response('Forbidden', { status: 403 });
  }
  if (path.startsWith('/account') && !ctx.locals.user) {
    return ctx.redirect(`/login?next=${encodeURIComponent(path)}`);
  }

  const res = await next();
  // Pages for logged-in users or with personal data must never be cached by Nginx/CDN.
  if (!res.headers.has('cache-control')) {
    res.headers.set('cache-control', 'private, no-store');
  }
  return res;
});
