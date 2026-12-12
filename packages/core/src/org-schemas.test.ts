import { describe, expect, it } from 'vitest';
import {
  createFolderInputSchema,
  createListInputSchema,
  createTagInputSchema,
  hexColorSchema,
  MAX_ORG_NAME_LENGTH,
  orgNameSchema,
  updateFolderInputSchema,
  updateListInputSchema,
  updateTagInputSchema,
} from './org-schemas.js';
import {
  createTaskInputSchema,
  MAX_TAGS_PER_TASK,
  tagIdsInputSchema,
  updateTaskInputSchema,
} from './task-schemas.js';

const UUID_V7_A = '01950000-0000-7000-8000-0000000000a1';
const UUID_V7_B = '01950000-0000-7000-8000-0000000000b2';
const UUID_V4 = '550e8400-e29b-41d4-a716-446655440000';

describe('organization schemas', () => {
  it('validates and trims org names (1..100 chars)', () => {
    expect(orgNameSchema.parse('  Work  ')).toBe('Work');
    expect(orgNameSchema.parse('a'.repeat(MAX_ORG_NAME_LENGTH))).toHaveLength(MAX_ORG_NAME_LENGTH);

    for (const [bad, code] of [
      ['', 'invalid_name'],
      ['   ', 'invalid_name'],
      [123, 'invalid_name'],
      ['a'.repeat(MAX_ORG_NAME_LENGTH + 1), 'name_too_long'],
    ] as const) {
      const res = orgNameSchema.safeParse(bad);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe(code);
      }
    }
  });

  it('validates and lowercases #RRGGBB hex colors', () => {
    expect(hexColorSchema.parse('#3B82F6')).toBe('#3b82f6');
    expect(hexColorSchema.parse('#00ffaa')).toBe('#00ffaa');

    for (const bad of ['', '#fff', '3b82f6', '#3b82f6ff', '#gggggg', 'blue', 123]) {
      const res = hexColorSchema.safeParse(bad);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe('invalid_color');
      }
    }
  });

  it('validates folder, list, and tag create/update inputs with strict objects and UUIDv7 ids', () => {
    expect(
      createFolderInputSchema.parse({ id: UUID_V7_A.toUpperCase(), name: '  Projects  ' }),
    ).toEqual({
      id: UUID_V7_A,
      name: 'Projects',
    });

    expect(
      createListInputSchema.parse({
        id: UUID_V7_A.toUpperCase(),
        name: '  Roadmap  ',
        color: '#FF00AA',
        folderId: UUID_V4.toUpperCase(),
      }),
    ).toEqual({
      id: UUID_V7_A,
      name: 'Roadmap',
      color: '#ff00aa',
      folderId: UUID_V4,
    });

    expect(createListInputSchema.parse({ name: 'Defaulted' })).toEqual({
      name: 'Defaulted',
      color: null,
      folderId: null,
    });

    expect(createTagInputSchema.parse({ name: '  Urgent  ', color: '#EF4444' })).toEqual({
      name: 'Urgent',
      color: '#ef4444',
    });
    expect(createTagInputSchema.parse({ name: 'Plain' })).toEqual({
      name: 'Plain',
      color: null,
    });

    // Reject UUIDv4 on client create IDs
    for (const [schema, payload] of [
      [createFolderInputSchema, { id: UUID_V4, name: 'x' }],
      [createListInputSchema, { id: UUID_V4, name: 'x' }],
      [createTagInputSchema, { id: UUID_V4, name: 'x' }],
    ] as const) {
      const res = schema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe('invalid_uuid');
      }
    }

    // Reject unknown fields across all org schemas
    for (const [schema, payload] of [
      [createFolderInputSchema, { name: 'a', extra: 1 }],
      [updateFolderInputSchema, { version: 1, name: 'a', extra: 1 }],
      [createListInputSchema, { name: 'a', extra: 1 }],
      [updateListInputSchema, { version: 1, name: 'a', extra: 1 }],
      [createTagInputSchema, { name: 'a', extra: 1 }],
      [updateTagInputSchema, { version: 1, name: 'a', extra: 1 }],
    ] as const) {
      const res = schema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe('unknown_field');
      }
    }

    // Reject empty patches
    for (const schema of [updateFolderInputSchema, updateListInputSchema, updateTagInputSchema]) {
      const res = schema.safeParse({ version: 1 });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe('empty_patch');
      }
    }
  });

  it('validates tagIds (lowercasing, duplicate detection, and max limit) on task inputs', () => {
    expect(tagIdsInputSchema.parse([UUID_V7_A.toUpperCase(), UUID_V4.toUpperCase()])).toEqual([
      UUID_V7_A,
      UUID_V4,
    ]);

    const dupCase = createTaskInputSchema.safeParse({
      listId: UUID_V7_A,
      title: 'Tagged task',
      tagIds: [UUID_V7_B, UUID_V7_B.toUpperCase()],
    });
    expect(dupCase.success).toBe(false);
    if (!dupCase.success) {
      expect(dupCase.error.issues[0]?.message).toBe('duplicate_tag_ids');
    }

    const dupPatch = updateTaskInputSchema.safeParse({
      version: 1,
      tagIds: [UUID_V4, UUID_V4],
    });
    expect(dupPatch.success).toBe(false);
    if (!dupPatch.success) {
      expect(dupPatch.error.issues[0]?.message).toBe('duplicate_tag_ids');
    }

    const tooMany = Array.from(
      { length: MAX_TAGS_PER_TASK + 1 },
      (_, i) => `01950000-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    const tooManyRes = tagIdsInputSchema.safeParse(tooMany);
    expect(tooManyRes.success).toBe(false);
    if (!tooManyRes.success) {
      expect(tooManyRes.error.issues[0]?.message).toBe('too_many_tags');
    }
  });
});
