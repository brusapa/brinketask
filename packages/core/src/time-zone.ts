/** Fixed-offset identifiers: `+01:00`, `-0530`, `Z`, and the `Etc/GMT±N` aliases. */
const fixedOffsetPattern = /^(?:[+-]\d{2}(?::?\d{2}){0,2}(?:\.\d+)?|z|etc\/gmt[+-]\d{1,2})$/i;

let canonicalIds: Map<string, string> | undefined;

/** Lower-case id → id as listed by `Intl.supportedValuesOf('timeZone')`. */
function canonicalIdMap(): Map<string, string> {
  canonicalIds ??= new Map(
    [...Intl.supportedValuesOf('timeZone'), 'UTC'].map((id) => [id.toLowerCase(), id]),
  );
  return canonicalIds;
}

/**
 * Validates an IANA time zone that follows a region's civil time (for example `Europe/Madrid`).
 * Returns the identifier with the canonical letter case when the runtime lists it
 * (`europe/madrid` → `Europe/Madrid`, `utc` → `UTC`), or `null` when it is unknown or is a fixed
 * offset (`+01:00`, `Z`, `Etc/GMT+1`). Links are not resolved (`US/Eastern` stays as given), in
 * line with DECISIONS.md ("Regional IANA time zones").
 */
export function normalizeRegionTimeZone(value: string): string | null {
  const id = value.trim();
  if (id === '' || fixedOffsetPattern.test(id)) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: id });
  } catch {
    return null;
  }
  return canonicalIdMap().get(id.toLowerCase()) ?? id;
}
