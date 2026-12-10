import { describe, expect, it } from 'vitest';
import { metaSchema, version } from './index.js';

describe('metaSchema', () => {
  it('accepts the current application metadata', () => {
    expect(metaSchema.parse({ name: 'BrinkeTask', version })).toEqual({
      name: 'BrinkeTask',
      version,
    });
  });

  it('rejects an unknown application name', () => {
    expect(metaSchema.safeParse({ name: 'Other', version }).success).toBe(false);
  });
});
