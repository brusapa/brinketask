import { normalizeRegionTimeZone } from '@brinketask/core';
export const zones = [
  ...new Set([
    'UTC',
    ...Intl.supportedValuesOf('timeZone')
      .map(normalizeRegionTimeZone)
      .filter((zone): zone is string => !!zone),
  ]),
].sort();
