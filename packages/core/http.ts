import type { Context, MiddlewareHandler } from 'hono';

/** Güvenlik başlıkları: satır içi betik ve stil yok, çerçeveleme yok. */
export const secureHeaders = (o: { https: boolean; connect?: string[]; script?: string[]; frame?: string[]; style?: string[] }): MiddlewareHandler => async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('Content-Security-Policy', [
    "default-src 'none'", `script-src 'self' ${(o.script ?? []).join(' ')}`.trim(), `style-src 'self' ${(o.style ?? []).join(' ')}`.trim(),
    "img-src 'self' data:", "font-src 'self'", `connect-src 'self' ${(o.connect ?? []).join(' ')}`.trim(),
    `frame-src ${(o.frame ?? ["'none'"]).join(' ')}`, "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'", "manifest-src 'self'",
  ].join('; '));
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (o.https) h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
};

/** Çerezle yapılan yazma isteklerinde Origin denetimi (SameSite=Lax üstüne ikinci katman). */
export const originCheck = (appUrl: string, skip: (path: string) => boolean): MiddlewareHandler => async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !skip(c.req.path)) {
    const origin = c.req.header('origin');
    const site = c.req.header('sec-fetch-site');
    const ok = origin ? origin === new URL(appUrl).origin : site === 'same-origin';
    if (!ok) return c.text('Geçersiz istek kaynağı (Origin). APP_URL ayarını ve adres çubuğunu kontrol edin.', 403);
  }
  await next();
};

export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  check(key: string, max: number, windowMs: number, now = Date.now()): boolean {
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.reset < now) { this.hits.set(key, { n: 1, reset: now + windowMs }); return true; }
    return ++h.n <= max;
  }
}

/** Ters vekil arkasında yalnızca TRUST_PROXY=1 iken X-Forwarded-For'a güvenilir. */
export function clientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) { const f = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim(); if (f) return f; }
  return (c.env as any)?.incoming?.socket?.remoteAddress ?? 'yerel';
}

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (m) => `&#${m.charCodeAt(0)};`);
export function log(level: 'info' | 'warn' | 'error', msg: string, extra: object = {}) {
  console[level === 'info' ? 'log' : level](JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra }));
}
