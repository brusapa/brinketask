import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const databaseUrl = 'postgres://user:secret@localhost:5432/brinketask';
const tmp = mkdtempSync(join(tmpdir(), 'brinketask-config-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function configError(env: Record<string, string>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('applies defaults', () => {
    const config = loadConfig({ DATABASE_URL: databaseUrl });
    expect(config).toMatchObject({
      host: '0.0.0.0',
      port: 8080,
      databaseUrl,
      publicUrl: undefined,
      migrate: true,
      logLevel: 'info',
    });
  });

  it('parses explicit values', () => {
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      HOST: '127.0.0.1',
      PORT: '3000',
      BRINKETASK_PUBLIC_URL: 'https://tasks.example.com/',
      BRINKETASK_MIGRATE: 'false',
      BRINKETASK_STATIC_DIR: '/srv/web',
      BRINKETASK_LOG_LEVEL: 'debug',
    });
    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 3000,
      publicUrl: 'https://tasks.example.com',
      migrate: false,
      staticDir: '/srv/web',
      logLevel: 'debug',
    });
  });

  it('treats empty variables as unset', () => {
    expect(loadConfig({ DATABASE_URL: databaseUrl, PORT: '' }).port).toBe(8080);
  });

  it('reports every invalid variable at once', () => {
    const error = configError({ PORT: '99999', BRINKETASK_MIGRATE: 'maybe' });
    expect(error.issues).toHaveLength(3);
    expect(error.message).toContain('DATABASE_URL: is required');
    expect(error.message).toContain('PORT');
    expect(error.message).toContain('BRINKETASK_MIGRATE');
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(configError({ DATABASE_URL: 'mysql://localhost/db' }).message).toContain(
      'DATABASE_URL: must be a postgres:// or postgresql:// URL',
    );
  });

  it('reads secrets from *_FILE variables', () => {
    const file = join(tmp, 'database-url');
    writeFileSync(file, `${databaseUrl}\n`);
    expect(loadConfig({ DATABASE_URL_FILE: file }).databaseUrl).toBe(databaseUrl);
  });

  it('rejects setting both a secret and its *_FILE variant', () => {
    const file = join(tmp, 'database-url-both');
    writeFileSync(file, databaseUrl);
    expect(configError({ DATABASE_URL: databaseUrl, DATABASE_URL_FILE: file }).message).toContain(
      'DATABASE_URL and DATABASE_URL_FILE are both set',
    );
  });

  it('reports unreadable secret files', () => {
    expect(configError({ DATABASE_URL_FILE: join(tmp, 'missing') }).message).toContain(
      'DATABASE_URL_FILE: cannot read',
    );
  });
});
