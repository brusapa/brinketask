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

  it('leaves OIDC disabled when no OIDC variable is set', () => {
    const config = loadConfig({ DATABASE_URL: databaseUrl });
    expect(config.oidc).toBeUndefined();
    expect(config.defaultTimeZone).toBe('Europe/Madrid');
    expect(config.trustProxy).toEqual([]);
  });

  it('parses the OIDC settings with their defaults', () => {
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      BRINKETASK_PUBLIC_URL: 'https://tasks.example.com/',
      BRINKETASK_OIDC_ISSUER: 'https://id.example.com',
      BRINKETASK_OIDC_CLIENT_ID: 'brinketask',
      BRINKETASK_OIDC_CLIENT_SECRET: 'client-secret',
    });
    expect(config.oidc).toEqual({
      issuer: 'https://id.example.com',
      clientId: 'brinketask',
      clientSecret: 'client-secret',
      redirectUri: 'https://tasks.example.com/auth/callback',
      allowedGroup: 'brinketask',
    });
  });

  it('reads the OIDC client secret from a file', () => {
    const file = join(tmp, 'client-secret');
    writeFileSync(file, 'from-file\n');
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      BRINKETASK_PUBLIC_URL: 'http://localhost:8080',
      BRINKETASK_OIDC_ISSUER: 'http://localhost:1411',
      BRINKETASK_OIDC_CLIENT_ID: 'brinketask',
      BRINKETASK_OIDC_CLIENT_SECRET_FILE: file,
      BRINKETASK_OIDC_REDIRECT_URI: 'http://localhost:8080/auth/callback',
      BRINKETASK_OIDC_ALLOWED_GROUP: 'family',
    });
    expect(config.oidc).toMatchObject({ clientSecret: 'from-file', allowedGroup: 'family' });
  });

  it('requires the client and the public URL once the issuer is set', () => {
    const error = configError({
      DATABASE_URL: databaseUrl,
      BRINKETASK_OIDC_ISSUER: 'https://id.example.com',
    });
    expect(error.message).toContain('BRINKETASK_OIDC_CLIENT_ID: is required');
    expect(error.message).toContain('BRINKETASK_OIDC_CLIENT_SECRET: is required');
    expect(error.message).toContain('BRINKETASK_PUBLIC_URL: is required');
  });

  it('requires the issuer when other OIDC variables are set', () => {
    expect(
      configError({ DATABASE_URL: databaseUrl, BRINKETASK_OIDC_CLIENT_ID: 'x' }).message,
    ).toContain('BRINKETASK_OIDC_ISSUER: is required');
  });

  it('rejects a plain-HTTP issuer outside localhost and a foreign redirect URI', () => {
    const error = configError({
      DATABASE_URL: databaseUrl,
      BRINKETASK_PUBLIC_URL: 'https://tasks.example.com',
      BRINKETASK_OIDC_ISSUER: 'http://id.example.com',
      BRINKETASK_OIDC_CLIENT_ID: 'brinketask',
      BRINKETASK_OIDC_CLIENT_SECRET: 'client-secret',
      BRINKETASK_OIDC_REDIRECT_URI: 'https://evil.example.net/auth/callback',
    });
    expect(error.message).toContain('BRINKETASK_OIDC_ISSUER: must be an https:// URL');
    expect(error.message).toContain('BRINKETASK_OIDC_REDIRECT_URI: must be on the origin');
  });

  it('never puts the client secret in error messages', () => {
    const error = configError({
      DATABASE_URL: databaseUrl,
      BRINKETASK_OIDC_ISSUER: 'not a url',
      BRINKETASK_OIDC_CLIENT_ID: 'brinketask',
      BRINKETASK_OIDC_CLIENT_SECRET: 'super-secret-value',
    });
    expect(error.message).not.toContain('super-secret-value');
  });

  it('validates and normalizes the default time zone', () => {
    expect(
      loadConfig({ DATABASE_URL: databaseUrl, BRINKETASK_DEFAULT_TIME_ZONE: 'europe/berlin' })
        .defaultTimeZone,
    ).toBe('Europe/Berlin');
    for (const zone of ['+01:00', 'Etc/GMT-1', 'Mars/Olympus']) {
      expect(
        configError({ DATABASE_URL: databaseUrl, BRINKETASK_DEFAULT_TIME_ZONE: zone }).message,
      ).toContain('BRINKETASK_DEFAULT_TIME_ZONE: must be an IANA time zone of a region');
    }
  });

  it('parses the trusted proxies', () => {
    expect(
      loadConfig({ DATABASE_URL: databaseUrl, BRINKETASK_TRUST_PROXY: '127.0.0.1,198.51.100.0/24' })
        .trustProxy,
    ).toEqual(['127.0.0.1', '198.51.100.0/24']);
    expect(
      configError({ DATABASE_URL: databaseUrl, BRINKETASK_TRUST_PROXY: 'proxy.local' }).message,
    ).toContain('BRINKETASK_TRUST_PROXY: invalid IP address or CIDR range');
  });

  it('reports unreadable secret files', () => {
    expect(configError({ DATABASE_URL_FILE: join(tmp, 'missing') }).message).toContain(
      'DATABASE_URL_FILE: cannot read',
    );
  });
});
