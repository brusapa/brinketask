#!/usr/bin/env node
/**
 * Generates `packages/core/src/zone-links.generated.ts` from an official IANA tzdata `backward`
 * file (and sibling `backzone` + `zone.tab` when present in the extracted tarball directory,
 * matching IANA `PACKRATDATA=backzone PACKRATLIST=zone.tab` / ECMA-402 primary zone semantics).
 *
 * Usage:
 *   node packages/core/scripts/gen-zone-links.mjs <path-to-backward> \
 *     [--version <tzdata-version>] [--backzone <path>] [--zone-tab <path>] \
 *     [--no-backzone] [--no-zone-tab] [--out <path>]
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(SCRIPT_DIR, '../src/zone-links.generated.ts');

const FIXED_OFFSET_PATTERN = /^(?:[+-]\d{2}(?::?\d{2}){0,2}(?:\.\d+)?|z|(?:etc\/)?gmt[+-]\d+)$/i;
const SYSTEM_V_PATTERN = /^systemv\//i;
const IDENTIFIER_KEY_PATTERN = /^[a-z][a-z0-9_]*$/i;

/**
 * Product-level POSIX-to-regional aliases emitted unconditionally regardless of tzdata version,
 * so future IANA releases dropping or altering these backward links cannot break normalization.
 */
const PRODUCT_ALIASES = Object.freeze({
  est5edt: 'America/New_York',
  cst6cdt: 'America/Chicago',
  mst7mdt: 'America/Denver',
  pst8pdt: 'America/Los_Angeles',
});

function parseArgs(argv) {
  let backwardPath = null;
  let version = null;
  let backzonePath = null;
  let zoneTabPath = null;
  let disableBackzone = false;
  let disableZoneTab = false;
  let outPath = DEFAULT_OUT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--version') {
      version = argv[++i] ?? null;
    } else if (arg === '--backzone') {
      backzonePath = argv[++i] ?? null;
    } else if (arg === '--zone-tab') {
      zoneTabPath = argv[++i] ?? null;
    } else if (arg === '--no-backzone') {
      disableBackzone = true;
    } else if (arg === '--no-zone-tab') {
      disableZoneTab = true;
    } else if (arg === '--out') {
      outPath = resolve(argv[++i] ?? '');
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node packages/core/scripts/gen-zone-links.mjs <backward> [--version <ver>] [--backzone <path>] [--zone-tab <path>] [--out <path>]',
      );
      process.exit(0);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (backwardPath === null) {
      backwardPath = resolve(arg);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (backwardPath === null) {
    throw new Error('Missing required argument: <path-to-backward>');
  }

  const dir = dirname(backwardPath);
  if (version === null) {
    const siblingVersion = resolve(dir, 'version');
    if (existsSync(siblingVersion)) {
      version = readFileSync(siblingVersion, 'utf8').trim();
    } else {
      throw new Error('Missing --version <tzdata-version> (and no sibling "version" file found)');
    }
  }
  if (!disableBackzone && backzonePath === null) {
    const siblingBackzone = resolve(dir, 'backzone');
    if (existsSync(siblingBackzone)) {
      backzonePath = siblingBackzone;
    }
  }
  if (!disableZoneTab && zoneTabPath === null) {
    const siblingZoneTab = resolve(dir, 'zone.tab');
    if (existsSync(siblingZoneTab)) {
      zoneTabPath = siblingZoneTab;
    }
  }

  return {
    backwardPath,
    version,
    backzonePath: backzonePath ? resolve(backzonePath) : null,
    zoneTabPath: zoneTabPath ? resolve(zoneTabPath) : null,
    outPath,
  };
}

function parseZoneTab(content) {
  const primaries = new Set();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const cols = rawLine.split('\t');
    if (cols[2]) {
      primaries.add(cols[2].trim());
    }
  }
  return primaries;
}

function parseBackwardLinks(content) {
  /** @type {Map<string, string>} lowercase link -> target */
  const links = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const noComment = rawLine.replace(/#.*$/, '').trim();
    if (noComment === '') continue;
    const parts = noComment.split(/\s+/);
    if (parts[0] === 'Link' && parts.length >= 3) {
      const target = parts[1];
      const link = parts[2];
      links.set(link.toLowerCase(), target);
    }
  }
  return links;
}

function applyBackzoneOverrides(links, backzoneContent, zoneTabPrimaries) {
  const primaryLowerSet = new Set([...zoneTabPrimaries].map((z) => z.toLowerCase()));
  for (const rawLine of backzoneContent.split(/\r?\n/)) {
    const matchRegular = rawLine.match(/^Link\s+(\S+)\s+(\S+)/);
    const matchPackrat = rawLine.match(/^#PACKRATLIST\s+zone\.tab\s+Link\s+(\S+)\s+(\S+)/);
    const match = matchRegular ?? matchPackrat;
    if (!match) continue;
    const [, target, link] = match;
    const lowerLink = link.toLowerCase();
    if (!primaryLowerSet.has(lowerLink)) {
      links.set(lowerLink, target);
    }
  }
}

function resolveChain(lowerLink, links) {
  const visited = new Set([lowerLink]);
  let current = links.get(lowerLink);
  while (current !== undefined) {
    const nextLower = current.toLowerCase();
    if (!links.has(nextLower)) {
      return current;
    }
    if (visited.has(nextLower)) {
      throw new Error(`Cycle detected while resolving link "${lowerLink}" at "${current}"`);
    }
    visited.add(nextLower);
    current = links.get(nextLower);
  }
  throw new Error(`Unresolvable link: "${lowerLink}"`);
}

function formatKey(key) {
  return IDENTIFIER_KEY_PATTERN.test(key) ? key : `'${key}'`;
}

function main() {
  const { backwardPath, version, backzonePath, zoneTabPath, outPath } = parseArgs(
    process.argv.slice(2),
  );

  const backwardContent = readFileSync(backwardPath, 'utf8');
  const rawLinks = parseBackwardLinks(backwardContent);

  const zoneTabPrimaries = zoneTabPath
    ? parseZoneTab(readFileSync(zoneTabPath, 'utf8'))
    : new Set();
  for (const primary of zoneTabPrimaries) {
    rawLinks.delete(primary.toLowerCase());
  }

  if (backzonePath) {
    applyBackzoneOverrides(rawLinks, readFileSync(backzonePath, 'utf8'), zoneTabPrimaries);
  }

  for (const [alias, target] of Object.entries(PRODUCT_ALIASES)) {
    rawLinks.set(alias, target);
  }

  /** @type {Array<[string, string]>} */
  const entries = [];
  for (const lowerLink of rawLinks.keys()) {
    if (FIXED_OFFSET_PATTERN.test(lowerLink) || SYSTEM_V_PATTERN.test(lowerLink)) {
      continue;
    }
    const target = resolveChain(lowerLink, rawLinks);
    if (target.toLowerCase().startsWith('etc/')) {
      // UTC aliases (Etc/UTC, Etc/GMT, GMT, UCT, Universal, Zulu, etc.) are handled by
      // UTC_ALIASES in time-zone.ts; other Etc/* fixed-offset targets stay excluded/rejected.
      continue;
    }
    if (target.toLowerCase() === lowerLink) {
      continue;
    }
    entries.push([lowerLink, target]);
  }

  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const keySet = new Set(entries.map(([k]) => k));
  for (const [k, v] of entries) {
    if (keySet.has(v.toLowerCase())) {
      throw new Error(`Invariant failed: target "${v}" for "${k}" is itself a key in the table`);
    }
    if (v.toLowerCase().startsWith('etc/')) {
      throw new Error(`Invariant failed: target "${v}" for "${k}" starts with Etc/`);
    }
  }

  const inputsDescription =
    backzonePath && zoneTabPath
      ? 'using `backward` with `PACKRATDATA=backzone PACKRATLIST=zone.tab` (ECMA-402 primary zones).'
      : zoneTabPath
        ? 'using `backward` with `zone.tab` primary zones (without `backzone`).'
        : backzonePath
          ? 'using `backward` with `backzone` (without `zone.tab`).'
          : 'using `backward` only (without `backzone` or `zone.tab`).';

  const tarballUrl = `https://data.iana.org/time-zones/releases/tzdata${version}.tar.gz`;
  const lines = [
    '/**',
    ' * GENERATED FILE — DO NOT EDIT BY HAND.',
    ' *',
    ` * Complete IANA backward-link -> primary-id mapping derived from IANA tzdata ${version}`,
    ` * (${tarballUrl}),`,
    ` * ${inputsDescription}`,
    ' *',
    ' * Links targeting `Etc/*` are excluded: UTC aliases map to `UTC` via `UTC_ALIASES` in',
    ' * `time-zone.ts`, while fixed-offset zones (`Etc/GMT±N`, `GMT±N`) and `SystemV/*` stay rejected.',
    ' * Product-level POSIX aliases (`EST5EDT`, `CST6CDT`, `MST7MDT`, `PST8PDT`) are emitted',
    ' * unconditionally via `PRODUCT_ALIASES` in `gen-zone-links.mjs`.',
    ' *',
    ' * To regenerate:',
    ' *   TZDATA_DIR="$(mktemp -d)"',
    ` *   curl -fsSL ${tarballUrl} | tar -xz -C "$TZDATA_DIR"`,
    ` *   node packages/core/scripts/gen-zone-links.mjs "$TZDATA_DIR/backward" --version ${version}`,
    ' *   rm -rf "$TZDATA_DIR"',
    ' */',
    '',
    `export const IANA_TZDATA_VERSION = '${version}';`,
    '',
    'export const IANA_ZONE_LINKS: Readonly<Record<string, string>> = Object.freeze({',
    ...entries.map(([key, target]) => `  ${formatKey(key)}: '${target}',`),
    '});',
    '',
  ];

  writeFileSync(outPath, lines.join('\n'), 'utf8');
  console.log(`Wrote ${entries.length} IANA zone links (tzdata ${version}) to ${outPath}`);
}

main();
