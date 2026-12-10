import { metaSchema, type Meta } from '@brinketask/core';

export async function fetchMeta(signal?: AbortSignal): Promise<Meta> {
  const response = await fetch('/api/v1/meta', {
    headers: { accept: 'application/json' },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`GET /api/v1/meta failed with ${response.status}`);
  return metaSchema.parse(await response.json());
}
