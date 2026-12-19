import type { MiddlewareHandler } from 'hono';

/**
 * Content-Security-Policy applied to every HTTP response.
 *
 * Notes on directives:
 * - `script-src 'self'`: no `'unsafe-inline'`, no `'unsafe-eval'`, no nonces (preserves static
 *   SPA caching; the Vite production build and `/auth/*` error pages contain zero inline scripts).
 * - `style-src 'self' 'unsafe-inline'`: required because `@radix-ui/react-dialog` (via
 *   `react-remove-scroll-bar` / `react-style-singleton`) injects a runtime `<style>` element with
 *   measured scrollbar widths when opening any Dialog or Sheet (cannot be statically hashed and
 *   cannot use nonces without breaking static caching). Note: standalone `/auth/*` error pages
 *   (`apps/server/src/auth/pages.ts`) only use a static `<style>` block, which could be hashed or
 *   moved to a stylesheet if Radix's runtime style injection is ever removed.
 * - `connect-src 'self'`: Web Push endpoints are contacted by the server (`WebPushProvider`), not
 *   by the browser; `PushManager.subscribe()` is handled internally by the browser UA, and the
 *   Service Worker only calls same-origin `/api/v1/notification-*` endpoints.
 * - `form-action 'self'`: login is a GET link navigation (`<a href="/auth/login">`) and logout is
 *   a same-origin `fetch()`, so no HTML form posts to the OIDC issuer.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/** Unused browser APIs and hardware sensors disabled via `Permissions-Policy`. */
export const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=()',
  'camera=()',
  'display-capture=()',
  'encrypted-media=()',
  'fullscreen=()',
  'geolocation=()',
  'gyroscope=()',
  'hid=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'picture-in-picture=()',
  'serial=()',
  'usb=()',
].join(', ');

/**
 * Baseline security headers set on every response (SPA, API, auth pages, `/sw.js`, 404s, 500s).
 * `Strict-Transport-Security` is intentionally omitted because TLS terminates at the reverse proxy.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': PERMISSIONS_POLICY,
  'X-Frame-Options': 'DENY',
};

function isNoStorePath(path: string): boolean {
  return (
    path === '/api' || path.startsWith('/api/') || path === '/auth' || path.startsWith('/auth/')
  );
}

/**
 * Applies the baseline HTTP security headers to every response, including error and 404 responses,
 * and ensures `/api/*` and `/auth/*` responses default to `Cache-Control: no-store`.
 */
export function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      c.header(name, value);
    }
    if (isNoStorePath(c.req.path) && !c.res.headers.has('cache-control')) {
      c.header('Cache-Control', 'no-store');
    }
  };
}
