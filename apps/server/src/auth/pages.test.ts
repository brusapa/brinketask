import { describe, expect, it } from 'vitest';
import { readGroups } from './routes.js';
import { renderErrorPage } from './pages.js';

describe('renderErrorPage', () => {
  it('renders the message and escapes values', () => {
    const html = renderErrorPage({
      title: 'auth.error.denied.title',
      body: 'auth.error.denied.body',
      values: { code: '<script>' },
      retry: true,
    });
    expect(html).toContain('Sign-in was not completed');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('href="/auth/login"');
  });
});

describe('readGroups', () => {
  it('reads arrays and single strings, and reports a missing claim', () => {
    expect(readGroups(['a', 1, 'b'])).toEqual(['a', 'b']);
    expect(readGroups('a')).toEqual(['a']);
    expect(readGroups(undefined)).toBeUndefined();
    expect(readGroups({})).toBeUndefined();
  });
});
