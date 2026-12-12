import {
  createFolderInputSchema,
  createListInputSchema,
  createTagInputSchema,
  updateFolderInputSchema,
  updateListInputSchema,
  updateTagInputSchema,
} from '@brinketask/core';
import { Hono } from 'hono';
import type { Db } from '../db/client.js';
import type { AppEnv } from '../http/env.js';
import type { InstantClock } from '../tasks/clock.js';
import {
  parseJsonBody,
  parseOptionalDeleteVersion,
  parseUuidParam,
  requireUserId,
} from '../tasks/routes.js';
import {
  createFolder,
  createList,
  createTag,
  deleteFolder,
  deleteList,
  deleteTag,
  listUserFolders,
  listUserTags,
  updateFolder,
  updateList,
  updateTag,
} from './service.js';

export interface OrgRoutesDeps {
  readonly db: Db;
  readonly now: InstantClock;
}

export function createOrgApiRoutes({ db, now }: OrgRoutesDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  // --- Folders ---

  router.get('/folders', async (c) => {
    const userId = requireUserId(c);
    const result = await listUserFolders(db, userId);
    return c.json({ folders: result }, 200);
  });

  router.post('/folders', async (c) => {
    const userId = requireUserId(c);
    const input = await parseJsonBody(c, createFolderInputSchema);
    const { folder, created } = await createFolder(db, userId, input, now());
    return c.json(folder, created ? 201 : 200);
  });

  router.patch('/folders/:id', async (c) => {
    const userId = requireUserId(c);
    const folderId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, updateFolderInputSchema);
    const folder = await updateFolder(db, userId, folderId, input, now());
    return c.json(folder, 200);
  });

  router.delete('/folders/:id', async (c) => {
    const userId = requireUserId(c);
    const folderId = parseUuidParam(c.req.param('id'));
    const version = await parseOptionalDeleteVersion(c);
    const deleted = await deleteFolder(db, userId, folderId, { version }, now());
    return c.json(deleted, 200);
  });

  // --- Lists ---

  router.post('/lists', async (c) => {
    const userId = requireUserId(c);
    const input = await parseJsonBody(c, createListInputSchema);
    const { list, created } = await createList(db, userId, input, now());
    return c.json(list, created ? 201 : 200);
  });

  router.patch('/lists/:id', async (c) => {
    const userId = requireUserId(c);
    const listId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, updateListInputSchema);
    const list = await updateList(db, userId, listId, input, now());
    return c.json(list, 200);
  });

  router.delete('/lists/:id', async (c) => {
    const userId = requireUserId(c);
    const listId = parseUuidParam(c.req.param('id'));
    const version = await parseOptionalDeleteVersion(c);
    const deleted = await deleteList(db, userId, listId, { version }, now());
    return c.json(deleted, 200);
  });

  // --- Tags ---

  router.get('/tags', async (c) => {
    const userId = requireUserId(c);
    const result = await listUserTags(db, userId);
    return c.json({ tags: result }, 200);
  });

  router.post('/tags', async (c) => {
    const userId = requireUserId(c);
    const input = await parseJsonBody(c, createTagInputSchema);
    const { tag, created } = await createTag(db, userId, input, now());
    return c.json(tag, created ? 201 : 200);
  });

  router.patch('/tags/:id', async (c) => {
    const userId = requireUserId(c);
    const tagId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, updateTagInputSchema);
    const tag = await updateTag(db, userId, tagId, input, now());
    return c.json(tag, 200);
  });

  router.delete('/tags/:id', async (c) => {
    const userId = requireUserId(c);
    const tagId = parseUuidParam(c.req.param('id'));
    const version = await parseOptionalDeleteVersion(c);
    const deleted = await deleteTag(db, userId, tagId, { version }, now());
    return c.json(deleted, 200);
  });

  return router;
}
