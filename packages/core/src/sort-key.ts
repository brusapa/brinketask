/**
 * Fractional indexing for manual order (`sort_key`), using base-62 ASCII digits sorted in strict
 * byte-wise (`COLLATE "C"`) order: `'0'..'9' < 'A'..'Z' < 'a'..'z'`.
 *
 * Compatible with the initial Inbox key `'a0'` (Greenspan/Rocicorp encoding):
 * - Integer part starts with a head character (`'a'..'z'` for lengths 1..26, `'Z'..'A'` for
 *   lengths 1..26 below `'a0'`) followed by that many base-62 digits.
 * - Optional fractional suffix of base-62 digits with no trailing `'0'`.
 */

const BASE_62_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const SMALLEST_INTEGER = 'A00000000000000000000000000';
const ZERO_INTEGER = 'a0';

function getIntegerLength(head: string): number {
  if (head >= 'a' && head <= 'z') {
    return head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  }
  if (head >= 'A' && head <= 'Z') {
    return 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  }
  throw new RangeError(`Invalid sort key head: "${head}"`);
}

function getIntegerPart(key: string): string {
  const head = key[0];
  if (head === undefined) {
    throw new RangeError('Sort key cannot be empty');
  }
  const intLen = getIntegerLength(head);
  if (intLen > key.length) {
    throw new RangeError(`Invalid sort key: "${key}"`);
  }
  return key.slice(0, intLen);
}

function validateInteger(intPart: string): void {
  if (intPart.length !== getIntegerLength(intPart[0] ?? '')) {
    throw new RangeError(`Invalid integer part in sort key: "${intPart}"`);
  }
  for (let i = 1; i < intPart.length; i++) {
    if (!BASE_62_DIGITS.includes(intPart[i]!)) {
      throw new RangeError(`Invalid digit in sort key: "${intPart}"`);
    }
  }
}

function validateOrderKey(key: string): void {
  if (key === SMALLEST_INTEGER) {
    throw new RangeError(`Invalid sort key: "${key}"`);
  }
  const intPart = getIntegerPart(key);
  validateInteger(intPart);
  const fracPart = key.slice(intPart.length);
  for (let i = 0; i < fracPart.length; i++) {
    if (!BASE_62_DIGITS.includes(fracPart[i]!)) {
      throw new RangeError(`Invalid fractional digit in sort key: "${key}"`);
    }
  }
  if (fracPart.endsWith(BASE_62_DIGITS[0]!)) {
    throw new RangeError(`Sort key cannot have trailing zero in fractional part: "${key}"`);
  }
}

function incrementInteger(x: string): string | null {
  validateInteger(x);
  const head = x[0]!;
  const digs = x.slice(1).split('');
  let carry = true;
  for (let i = digs.length - 1; carry && i >= 0; i--) {
    const d = BASE_62_DIGITS.indexOf(digs[i]!) + 1;
    if (d === BASE_62_DIGITS.length) {
      digs[i] = BASE_62_DIGITS[0]!;
    } else {
      digs[i] = BASE_62_DIGITS[d]!;
      carry = false;
    }
  }
  if (!carry) {
    return head + digs.join('');
  }
  if (head === 'Z') {
    return ZERO_INTEGER;
  }
  if (head === 'z') {
    return null;
  }
  const nextHead = String.fromCharCode(head.charCodeAt(0) + 1);
  if (nextHead > 'a') {
    digs.push(BASE_62_DIGITS[0]!);
  } else {
    digs.pop();
  }
  return nextHead + digs.join('');
}

function decrementInteger(x: string): string | null {
  validateInteger(x);
  const head = x[0]!;
  const digs = x.slice(1).split('');
  let borrow = true;
  for (let i = digs.length - 1; borrow && i >= 0; i--) {
    const d = BASE_62_DIGITS.indexOf(digs[i]!) - 1;
    if (d === -1) {
      digs[i] = BASE_62_DIGITS[BASE_62_DIGITS.length - 1]!;
    } else {
      digs[i] = BASE_62_DIGITS[d]!;
      borrow = false;
    }
  }
  if (!borrow) {
    return head + digs.join('');
  }
  if (head === 'a') {
    return 'Z' + BASE_62_DIGITS[BASE_62_DIGITS.length - 1]!;
  }
  if (head === 'A') {
    return null;
  }
  const prevHead = String.fromCharCode(head.charCodeAt(0) - 1);
  if (prevHead < 'Z') {
    digs.push(BASE_62_DIGITS[BASE_62_DIGITS.length - 1]!);
  } else {
    digs.pop();
  }
  return prevHead + digs.join('');
}

function midpoint(a: string, b: string | null): string {
  const zero = BASE_62_DIGITS[0]!;
  if (b !== null && a >= b) {
    throw new RangeError(`Expected "${a}" < "${b}"`);
  }
  if (a.endsWith(zero) || (b !== null && b.endsWith(zero))) {
    throw new RangeError('Fractional parts must not have trailing zeros');
  }
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? zero) === b[n]) {
      n++;
    }
    if (n > 0) {
      return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
    }
  }
  const digitA = a.length > 0 ? BASE_62_DIGITS.indexOf(a[0]!) : 0;
  const digitB = b !== null && b.length > 0 ? BASE_62_DIGITS.indexOf(b[0]!) : BASE_62_DIGITS.length;
  if (digitB - digitA > 1) {
    const midDigit = Math.round(0.5 * (digitA + digitB));
    return BASE_62_DIGITS[midDigit]!;
  }
  if (b !== null && b.length > 1) {
    return b.slice(0, 1);
  }
  return BASE_62_DIGITS[digitA]! + midpoint(a.slice(1), null);
}

/** Returns `true` if `value` is a valid fractional-indexing sort key. */
export function isValidFractionalKey(value: string): boolean {
  try {
    validateOrderKey(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates a fractional-indexing key strictly between `a` and `b` in byte-wise (`COLLATE "C"`)
 * order. Pass `null` for an unbounded side.
 */
export function generateKeyBetween(a: string | null, b: string | null): string {
  if (a !== null) validateOrderKey(a);
  if (b !== null) validateOrderKey(b);
  if (a !== null && b !== null && a >= b) {
    throw new RangeError(`Expected sort key "${a}" < "${b}"`);
  }
  if (a === null) {
    if (b === null) {
      return ZERO_INTEGER;
    }
    const ib = getIntegerPart(b);
    const fb = b.slice(ib.length);
    if (ib === SMALLEST_INTEGER) {
      return ib + midpoint('', fb);
    }
    if (ib < b) {
      return ib;
    }
    const res = decrementInteger(ib);
    if (res === null) {
      throw new RangeError('Cannot decrement smallest sort key integer');
    }
    return res;
  }
  if (b === null) {
    const ia = getIntegerPart(a);
    const fa = a.slice(ia.length);
    const i = incrementInteger(ia);
    return i === null ? ia + midpoint(fa, null) : i;
  }
  const ia = getIntegerPart(a);
  const fa = a.slice(ia.length);
  const ib = getIntegerPart(b);
  const fb = b.slice(ib.length);
  if (ia === ib) {
    return ia + midpoint(fa, fb);
  }
  const i = incrementInteger(ia);
  if (i === null) {
    throw new RangeError('Cannot increment largest sort key integer');
  }
  if (i < b) {
    return i;
  }
  return ia + midpoint(fa, null);
}

/**
 * Generates `n` strictly increasing fractional-indexing keys between `a` and `b`.
 * Uses balanced subdivision when bounded on both sides so key lengths stay short.
 */
export function generateNKeysBetween(a: string | null, b: string | null, n: number): string[] {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`Expected non-negative integer count, got ${n}`);
  }
  if (n === 0) return [];
  if (n === 1) return [generateKeyBetween(a, b)];
  if (b === null) {
    let c = generateKeyBetween(a, b);
    const result = [c];
    for (let i = 1; i < n; i++) {
      c = generateKeyBetween(c, b);
      result.push(c);
    }
    return result;
  }
  if (a === null) {
    let c = generateKeyBetween(a, b);
    const result = [c];
    for (let i = 1; i < n; i++) {
      c = generateKeyBetween(a, c);
      result.push(c);
    }
    result.reverse();
    return result;
  }
  const mid = Math.floor(n / 2);
  const c = generateKeyBetween(a, b);
  return [...generateNKeysBetween(a, c, mid), c, ...generateNKeysBetween(c, b, n - mid - 1)];
}
