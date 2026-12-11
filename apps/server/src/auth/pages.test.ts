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
  it('reads arrays of strings and single strings', () => {
    expect(readGroups({ groups: ['a', 'b'] })).toEqual(['a', 'b']);
    expect(readGroups({ groups: [] })).toEqual([]);
    expect(readGroups({ groups: 'a' })).toEqual(['a']);
  });

  it('reports an absent claim', () => {
    expect(readGroups({})).toBe('absent');
    expect(readGroups({ groups: undefined })).toBe('absent');
  });

  it.each([
    ['null', null],
    ['an object', { 0: 'brinketask' }],
    ['a number', 1],
    ['an array with a non-string item', ['brinketask', 1]],
    ['an array with null', ['brinketask', null]],
    ['a nested array', [['brinketask']]],
  ])('reports %s as malformed', (_case, value) => {
    expect(readGroups({ groups: value })).toBe('malformed');
  });
});
