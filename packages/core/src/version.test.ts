import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { version } from './version.js';

const repoRoot = resolve(import.meta.dirname, '../../..');

function readPackageVersion(relativePath: string): string {
  const parsed = JSON.parse(readFileSync(resolve(repoRoot, relativePath), 'utf8')) as {
    version: string;
  };
  return parsed.version;
}

describe('application version', () => {
  it('is a valid SemVer string matching all workspace package.json files', () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    for (const manifest of [
      'package.json',
      'packages/core/package.json',
      'apps/server/package.json',
      'apps/web/package.json',
    ]) {
      expect(readPackageVersion(manifest), manifest).toBe(version);
    }
  });
});
