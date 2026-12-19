import { createECDH } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, SECRET_VARIABLES } from './config.js';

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
      purgeIntervalMs: 900_000,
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

  describe('scheduler and VAPID configuration', () => {
    function generateTestVapidKeys(): { publicKey: string; privateKey: string } {
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      const priv = ecdh.getPrivateKey();
      const paddedPriv =
        priv.length < 32 ? Buffer.concat([Buffer.alloc(32 - priv.length), priv]) : priv;
      return {
        publicKey: ecdh.getPublicKey().toString('base64url'),
        privateKey: paddedPriv.toString('base64url'),
      };
    }

    it('defaults scheduler to true and vapid to undefined', () => {
      const config = loadConfig({ DATABASE_URL: databaseUrl });
      expect(config.scheduler).toBe(true);
      expect(config.vapid).toBeUndefined();
    });

    it('parses BRINKETASK_SCHEDULER=false', () => {
      const config = loadConfig({ DATABASE_URL: databaseUrl, BRINKETASK_SCHEDULER: 'false' });
      expect(config.scheduler).toBe(false);
    });

    it('parses and validates BRINKETASK_PURGE_INTERVAL_SECONDS', () => {
      expect(
        loadConfig({ DATABASE_URL: databaseUrl, BRINKETASK_PURGE_INTERVAL_SECONDS: '300' })
          .purgeIntervalMs,
      ).toBe(300_000);
      expect(
        configError({ DATABASE_URL: databaseUrl, BRINKETASK_PURGE_INTERVAL_SECONDS: '5' }).message,
      ).toContain('BRINKETASK_PURGE_INTERVAL_SECONDS');
      expect(
        configError({ DATABASE_URL: databaseUrl, BRINKETASK_PURGE_INTERVAL_SECONDS: '90000' })
          .message,
      ).toContain('BRINKETASK_PURGE_INTERVAL_SECONDS');
    });

    it('forwards BRINKETASK_PURGE_INTERVAL_SECONDS and uses *_FILE secrets in compose.yaml', () => {
      const composeSource = readFileSync(new URL('../../../compose.yaml', import.meta.url), 'utf8');
      // Uses short host variable PURGE_INTERVAL_SECONDS to avoid podman-compose 1.3's
      // self-referential `${VAR:-default}` interpolation bug.
      expect(composeSource).toMatch(
        /^\s*BRINKETASK_PURGE_INTERVAL_SECONDS:\s*\$\{PURGE_INTERVAL_SECONDS:-900\}\s*$/m,
      );
      for (const secretVar of SECRET_VARIABLES) {
        expect(composeSource).not.toMatch(new RegExp(`^\\s*${secretVar}:`, 'm'));
        expect(composeSource).toMatch(new RegExp(`^\\s*${secretVar}_FILE:\\s*/run/secrets/`, 'm'));
      }
    });

    it('parses complete VAPID settings and supports BRINKETASK_VAPID_PRIVATE_KEY_FILE', () => {
      const pair = generateTestVapidKeys();
      const direct = loadConfig({
        DATABASE_URL: databaseUrl,
        BRINKETASK_VAPID_PUBLIC_KEY: pair.publicKey,
        BRINKETASK_VAPID_PRIVATE_KEY: pair.privateKey,
        BRINKETASK_VAPID_SUBJECT: 'mailto:admin@example.com',
      });
      expect(direct.vapid).toEqual({
        publicKey: pair.publicKey,
        privateKey: pair.privateKey,
        subject: 'mailto:admin@example.com',
      });

      const keyFile = join(tmp, 'vapid-private-key');
      writeFileSync(keyFile, `${pair.privateKey}\n`);
      const fromFile = loadConfig({
        DATABASE_URL: databaseUrl,
        BRINKETASK_VAPID_PUBLIC_KEY: pair.publicKey,
        BRINKETASK_VAPID_PRIVATE_KEY_FILE: keyFile,
        BRINKETASK_VAPID_SUBJECT: 'https://tasks.example.com',
      });
      expect(fromFile.vapid).toEqual({
        publicKey: pair.publicKey,
        privateKey: pair.privateKey,
        subject: 'https://tasks.example.com',
      });
    });

    it('rejects setting both BRINKETASK_VAPID_PRIVATE_KEY and its _FILE variant', () => {
      const pair = generateTestVapidKeys();
      const keyFile = join(tmp, 'vapid-private-both');
      writeFileSync(keyFile, pair.privateKey);
      const err = configError({
        DATABASE_URL: databaseUrl,
        BRINKETASK_VAPID_PUBLIC_KEY: pair.publicKey,
        BRINKETASK_VAPID_PRIVATE_KEY: pair.privateKey,
        BRINKETASK_VAPID_PRIVATE_KEY_FILE: keyFile,
        BRINKETASK_VAPID_SUBJECT: 'mailto:admin@example.com',
      });
      expect(err.message).toContain(
        'BRINKETASK_VAPID_PRIVATE_KEY and BRINKETASK_VAPID_PRIVATE_KEY_FILE are both set',
      );
    });

    it('rejects partial VAPID configuration naming the required pair', () => {
      const pair = generateTestVapidKeys();

      const onlyPub = configError({
        DATABASE_URL: databaseUrl,
        BRINKETASK_VAPID_PUBLIC_KEY: pair.publicKey,
      });
      expect(onlyPub.message).toContain('BRINKETASK_VAPID_PRIVATE_KEY');
      expect(onlyPub.message).toContain('BRINKETASK_VAPID_PUBLIC_KEY');
      expect(onlyPub.message).toContain('BRINKETASK_VAPID_SUBJECT');

      const onlyPriv = configError({
        DATABASE_URL: databaseUrl,
        BRINKETASK_VAPID_PRIVATE_KEY: pair.privateKey,
      });
      expect(onlyPriv.message).toContain('BRINKETASK_VAPID_PUBLIC_KEY');
      expect(onlyPriv.message).toContain('BRINKETASK_VAPID_PRIVATE_KEY');
      expect(onlyPriv.message).toContain('BRINKETASK_VAPID_SUBJECT');
      expect(onlyPriv.message).not.toContain(pair.privateKey);

      const onlySubject = configError({
        DATABASE_URL: databaseUrl,
        BRINKETASK_VAPID_SUBJECT: 'mailto:admin@example.com',
      });
      expect(onlySubject.message).toContain('BRINKETASK_VAPID_PUBLIC_KEY');
      expect(onlySubject.message).toContain('BRINKETASK_VAPID_PRIVATE_KEY');
    });

    it('rejects mismatched VAPID key pairs and invalid subjects without leaking the private key', () => {
      const pairA = generateTestVapidKeys();
      const pairB = generateTestVapidKeys();
      const mismatch = configError({
        DATABASE_URL: databaseUrl,
        BRINKETASK_VAPID_PUBLIC_KEY: pairA.publicKey,
        BRINKETASK_VAPID_PRIVATE_KEY: pairB.privateKey,
        BRINKETASK_VAPID_SUBJECT: 'http://insecure.example.com',
      });
      expect(mismatch.message).toContain('key pair mismatch');
      expect(mismatch.message).toContain('BRINKETASK_VAPID_SUBJECT: must be a valid mailto:');
      expect(mismatch.message).not.toContain(pairB.privateKey);
    });
  });
});
