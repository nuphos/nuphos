import { infiniteQueryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryKeys } from './keys.ts'

/** Every key listing of a namespace, whatever its prefix: what a write has to refresh. */
export const kvKeysKey = (teamId: string, accountId: string, namespaceId: string) =>
  queryKeys.cloudflare(teamId, accountId, 'kv', namespaceId, 'keys')

/** One namespace's keys under a prefix, read a page at a time. */
export const kvKeysQuery = (
  teamId: string,
  accountId: string,
  namespaceId: string,
  prefix: string,
) =>
  infiniteQueryOptions({
    queryKey: [...kvKeysKey(teamId, accountId, namespaceId), prefix],
    queryFn: ({ pageParam }) =>
      api.atlasListCloudflareKvKeys(teamId, accountId, namespaceId, prefix || undefined, pageParam),
    initialPageParam: null as string | null,
    // Cloudflare ends a listing with an empty cursor, not a missing one.
    getNextPageParam: (page) => (page.cursor ? page.cursor : null),
  })
