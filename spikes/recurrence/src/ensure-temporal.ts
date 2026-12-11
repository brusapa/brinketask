/**
 * Guarded runtime bootstrap for environments without native `globalThis.Temporal`
 * (e.g. Node 24 LTS). Not imported by the core engine (`src/index.ts`), which
 * consumes `globalThis.Temporal` directly with zero static polyfill imports.
 */

export type TemporalSource = 'native' | 'polyfill' | 'pre-existing';

const NATIVE_CODE_RE = /^function\s+[A-Za-z0-9_$]*\s*\(\)\s*\{\s*\[native code\]\s*\}$/;

function isNativeBuiltin(fn: unknown): boolean {
  if (typeof fn !== 'function') {
    return false;
  }
  try {
    return NATIVE_CODE_RE.test(Function.prototype.toString.call(fn).trim());
  } catch {
    return false;
  }
}

/**
 * Classifies an already-present `globalThis.Temporal` implementation without
 * statically importing any polyfill:
 * - `'native'` ONLY when core constructors and methods report native engine code.
 * - `'polyfill'` when known JS polyfill markers are detected (e.g. `temporal-polyfill`
 *   preloaded via `--import=temporal-polyfill/global`, or `@js-temporal/polyfill`).
 * - `'pre-existing'` for any other non-native pre-installed Temporal implementation.
 */
export function classifyExistingTemporal(temporal: unknown): TemporalSource {
  if (typeof temporal !== 'object' || temporal === null) {
    return 'pre-existing';
  }
  const t = temporal as Partial<typeof Temporal>;
  if (
    isNativeBuiltin(t.PlainDate) &&
    isNativeBuiltin(t.ZonedDateTime) &&
    isNativeBuiltin(t.Instant) &&
    isNativeBuiltin(t.PlainDate?.from)
  ) {
    return 'native';
  }

  try {
    const plainDateSrc =
      typeof t.PlainDate === 'function' ? Function.prototype.toString.call(t.PlainDate) : '';
    const plainDateFromSrc =
      typeof t.PlainDate?.from === 'function'
        ? Function.prototype.toString.call(t.PlainDate.from)
        : '';
    if (
      plainDateSrc.includes('checkIsoDateInBounds') ||
      plainDateFromSrc.includes('createPlainDate') ||
      plainDateFromSrc.includes('toPlainDateSlots') ||
      plainDateSrc.includes('iso8601')
    ) {
      return 'polyfill';
    }
  } catch {
    // Fall through to 'pre-existing'
  }

  return 'pre-existing';
}

let detectedSource: TemporalSource;

if (typeof globalThis.Temporal === 'undefined') {
  await import('temporal-polyfill/global');
  detectedSource = 'polyfill';
} else {
  detectedSource = classifyExistingTemporal(globalThis.Temporal);
}

export const temporalSource: TemporalSource = detectedSource;
