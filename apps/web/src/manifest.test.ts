import { expect, it } from 'vitest';
import raw from '../public/manifest.webmanifest?raw';

it('declares a standalone app with normal and maskable launcher icons', () => {
  const manifest = JSON.parse(raw) as Record<string, unknown>;
  expect(manifest).toMatchObject({
    name: 'BrinkeTask',
    short_name: 'BrinkeTask',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    theme_color: '#ffffff',
    background_color: '#ffffff',
  });
  expect(manifest.description).toMatch(/\S/);
  for (const purpose of ['any', 'maskable']) {
    for (const sizes of ['192x192', '512x512']) {
      expect(manifest.icons).toContainEqual(
        expect.objectContaining({ type: 'image/png', purpose, sizes }),
      );
    }
  }
  expect(manifest.icons).toContainEqual(
    expect.objectContaining({ type: 'image/svg+xml', sizes: 'any' }),
  );
});
