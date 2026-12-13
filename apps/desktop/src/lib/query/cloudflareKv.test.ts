import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query'

const calls: { prefix?: string; cursor?: string | null }[] = []
let pages: Record<string, { keys: { name: string }[]; cursor: string }> = {}

mock.module('../../api.ts', {
  namedExports: {
    api: {
      atlasListCloudflareKvKeys: async (
        _teamId: string,
        _accountId: string,
        _namespaceId: string,
        prefix?: string,
        cursor?: string | null,
      ) => {
        calls.push({ prefix, cursor })

        return pages[cursor ?? '']
      },
    },
  },
})
mock.module('../../components/ui/toast.ts', { namedExports: { toast: { apiError: () => null } } })
mock.module('../../i18n/index.ts', { namedExports: { t: (text: string) => text } })

const { kvKeysKey, kvKeysQuery } = await import('./cloudflareKv.ts')
const { refreshAfterWrite } = await import('./refreshAfterWrite.ts')

const names = (data?: { pages: { keys: { name: string }[] }[] }) =>
  data?.pages.flatMap((page) => page.keys.map((key) => key.name))

function watch(client: QueryClient, prefix: string) {
  const observer = new InfiniteQueryObserver(client, kvKeysQuery('t', 'a', 'n', prefix))

  return { observer, stop: observer.subscribe(() => null) }
}

test('a listing ends at the empty cursor Cloudflare sends on the last page', async () => {
  calls.length = 0
  pages = {
    '': { keys: [{ name: 'a' }], cursor: 'c1' },
    c1: { keys: [{ name: 'b' }], cursor: '' },
  }
  const client = new QueryClient()
  const { observer, stop } = watch(client, '')

  await observer.refetch()
  assert.equal(observer.getCurrentResult().hasNextPage, true)
  await observer.fetchNextPage()
  assert.deepEqual(names(observer.getCurrentResult().data), ['a', 'b'])
  assert.equal(observer.getCurrentResult().hasNextPage, false)
  assert.deepEqual(
    calls.map((call) => call.cursor),
    [null, 'c1'],
  )
  stop()
})

test('a write refreshes the loaded pages and marks every other prefix stale', async () => {
  calls.length = 0
  pages = {
    '': { keys: [{ name: 'a' }], cursor: 'c1' },
    c1: { keys: [{ name: 'b' }], cursor: '' },
  }
  const client = new QueryClient()
  const all = watch(client, '')

  await all.observer.refetch()
  await all.observer.fetchNextPage()
  // The same namespace under a prefix, read earlier and now off screen.
  await client.prefetchInfiniteQuery(kvKeysQuery('t', 'a', 'n', 'a'))
  calls.length = 0
  pages = {
    '': { keys: [{ name: 'a' }, { name: 'new' }], cursor: 'c1' },
    c1: { keys: [{ name: 'b' }], cursor: '' },
  }
  await refreshAfterWrite(client, { queryKey: kvKeysKey('t', 'a', 'n') })
  // Both pages are still loaded, and the first now has the written key.
  assert.deepEqual(names(all.observer.getCurrentResult().data), ['a', 'new', 'b'])
  // A prefix off screen is read again when it is shown next, instead of from the old rows.
  assert.equal(client.getQueryState(kvKeysQuery('t', 'a', 'n', 'a').queryKey)?.isInvalidated, true)
  all.stop()
})
