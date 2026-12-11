import { authMessage, type AuthMessageKey } from './messages.js';

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

export interface ErrorPage {
  title: AuthMessageKey;
  body: AuthMessageKey;
  values?: Record<string, string>;
  /** Show a "Try again" link to /auth/login instead of "Back to BrinkeTask". */
  retry?: boolean;
}

/** A minimal, self-contained HTML page (no scripts, no external resources, light/dark). */
export function renderErrorPage(page: ErrorPage): string {
  const title = escapeHtml(authMessage(page.title));
  const body = escapeHtml(authMessage(page.body, page.values));
  const link = page.retry
    ? `<a href="/auth/login">${escapeHtml(authMessage('auth.retry'))}</a>`
    : `<a href="/">${escapeHtml(authMessage('auth.home'))}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title} · ${escapeHtml(authMessage('auth.title'))}</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a}
main{max-width:28rem;padding:2rem;border-radius:.75rem;background:#fff;box-shadow:0 1px 3px rgb(0 0 0/.1)}
h1{font-size:1.25rem;margin:0 0 .75rem}p{line-height:1.5}a{color:#2563eb}
@media (prefers-color-scheme:dark){body{background:#020617;color:#e2e8f0}main{background:#0f172a}a{color:#60a5fa}}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${body}</p>
<p>${link}</p>
</main>
</body>
</html>
`;
}
