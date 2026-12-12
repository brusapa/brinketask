import {
  folderResponseSchema,
  listResponseSchema,
  tagResponseSchema,
  foldersResponseSchema,
  tagsResponseSchema,
  deleteFolderResponseSchema,
  deleteListResponseSchema,
  deleteTagResponseSchema,
  type FolderDto,
  type ListDto,
  type TagDto,
  type CreateFolderInput,
  type CreateListInput,
  type CreateTagInput,
  type UpdateFolderInput,
  type UpdateListInput,
  type UpdateTagInput,
} from '@brinketask/core';
import { request, lists } from './tasks';

function resource<Create, Update, Row>(
  path: string,
  schema: { parse(value: unknown): Row },
  deleted: typeof deleteFolderResponseSchema,
) {
  return {
    create: (body: Create & { id: string }) => request(path, schema, 'POST', body),
    patch: (id: string, body: Update) => request(path + '/' + id, schema, 'PATCH', body),
    remove: (id: string, version: number) =>
      request(path + '/' + id, deleted, 'DELETE', { version }),
  };
}
export const folders = resource<CreateFolderInput, UpdateFolderInput, FolderDto>(
  '/folders',
  folderResponseSchema,
  deleteFolderResponseSchema,
);
export const projects = resource<CreateListInput, UpdateListInput, ListDto>(
  '/lists',
  listResponseSchema,
  deleteListResponseSchema,
);
export const tags = resource<CreateTagInput, UpdateTagInput, TagDto>(
  '/tags',
  tagResponseSchema,
  deleteTagResponseSchema,
);

export async function loadOrganization() {
  const [a, b, c] = await Promise.all([
    lists(),
    request('/folders', foldersResponseSchema),
    request('/tags', tagsResponseSchema),
  ]);
  return { ...a, ...b, ...c };
}
export type Organization = Awaited<ReturnType<typeof loadOrganization>>;
