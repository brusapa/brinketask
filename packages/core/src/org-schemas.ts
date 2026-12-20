import { z } from './zod.js';
import { sortKeySchema, uuidSchema, uuidv7Schema, versionSchema } from './task-schemas.js';

function strictObjectError(invalidObjectCode: string) {
  return (issue: { readonly code: string }): string =>
    issue.code === 'unrecognized_keys' ? 'unknown_field' : invalidObjectCode;
}

export const MAX_ORG_NAME_LENGTH = 100;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Trimmed 1..100 character name for folders, lists, and tags. */
export const orgNameSchema = z
  .string({ error: 'invalid_name' })
  .trim()
  .min(1, { error: 'invalid_name' })
  .max(MAX_ORG_NAME_LENGTH, { error: 'name_too_long' });

/** Six-digit hex color (`#RRGGBB`), normalized to lowercase (`#rrggbb`). */
export const hexColorSchema = z
  .string({ error: 'invalid_color' })
  .regex(HEX_COLOR_RE, { error: 'invalid_color' })
  .transform((v) => v.toLowerCase());

// --- Folder inputs & DTOs -----------------------------------------------------------------------

export const createFolderInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    name: orgNameSchema,
    sortKey: sortKeySchema.optional(),
  },
  { error: strictObjectError('invalid_folder_input') },
);
export type CreateFolderInput = z.infer<typeof createFolderInputSchema>;

export const updateFolderInputSchema = z
  .strictObject(
    {
      version: versionSchema,
      name: orgNameSchema.optional(),
      sortKey: sortKeySchema.optional(),
    },
    { error: strictObjectError('invalid_folder_patch') },
  )
  .refine((v) => v.name !== undefined || v.sortKey !== undefined, {
    error: 'empty_patch',
  });
export type UpdateFolderInput = z.infer<typeof updateFolderInputSchema>;

export const folderResponseSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  sortKey: z.string(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FolderDto = z.infer<typeof folderResponseSchema>;

export const foldersResponseSchema = z.object({
  folders: z.array(folderResponseSchema),
});
export type FoldersResponse = z.infer<typeof foldersResponseSchema>;

export const deleteFolderResponseSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  deletedAt: z.string(),
});
export type DeleteFolderResponse = z.infer<typeof deleteFolderResponseSchema>;

// --- List inputs & DTOs -------------------------------------------------------------------------

export const createListInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    name: orgNameSchema,
    color: hexColorSchema.nullable().optional().default(null),
    folderId: uuidSchema.nullable().optional().default(null),
    sortKey: sortKeySchema.optional(),
  },
  { error: strictObjectError('invalid_list_input') },
);
export type CreateListInput = z.infer<typeof createListInputSchema>;

export const updateListInputSchema = z
  .strictObject(
    {
      version: versionSchema,
      name: orgNameSchema.optional(),
      color: hexColorSchema.nullable().optional(),
      folderId: uuidSchema.nullable().optional(),
      sortKey: sortKeySchema.optional(),
    },
    { error: strictObjectError('invalid_list_patch') },
  )
  .refine(
    (v) =>
      v.name !== undefined ||
      v.color !== undefined ||
      v.folderId !== undefined ||
      v.sortKey !== undefined,
    { error: 'empty_patch' },
  );
export type UpdateListInput = z.infer<typeof updateListInputSchema>;

export const deleteListResponseSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  deletedAt: z.string(),
});
export type DeleteListResponse = z.infer<typeof deleteListResponseSchema>;

// --- Tag inputs & DTOs --------------------------------------------------------------------------

export const createTagInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    name: orgNameSchema,
    color: hexColorSchema.nullable().optional().default(null),
  },
  { error: strictObjectError('invalid_tag_input') },
);
export type CreateTagInput = z.infer<typeof createTagInputSchema>;

export const updateTagInputSchema = z
  .strictObject(
    {
      version: versionSchema,
      name: orgNameSchema.optional(),
      color: hexColorSchema.nullable().optional(),
    },
    { error: strictObjectError('invalid_tag_patch') },
  )
  .refine((v) => v.name !== undefined || v.color !== undefined, {
    error: 'empty_patch',
  });
export type UpdateTagInput = z.infer<typeof updateTagInputSchema>;

export const tagResponseSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color: z.string().nullable(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TagDto = z.infer<typeof tagResponseSchema>;

export const tagsResponseSchema = z.object({
  tags: z.array(tagResponseSchema),
});
export type TagsResponse = z.infer<typeof tagsResponseSchema>;

export const deleteTagResponseSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  deletedAt: z.string(),
});
export type DeleteTagResponse = z.infer<typeof deleteTagResponseSchema>;
