import { expect, test } from 'bun:test'

import { useLocalRuntimePresence } from '@/lib/test/doubles/local-runtime-presence'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import { assertRuntimeFileImportSupported } from './runtime-file-import-capability'

useRuntimeCatalog({
  requireRuntimeInstance: async (_team, id) => ({ id, provider: 'claude', kind: 'local' }) as never,
})
useLocalRuntimePresence({
  runtimePresenceStore: () => ({ get: async () => undefined }) as never,
})

test('files for a computer that is not running ask to start it, not to pick another agent', async () => {
  const error = await assertRuntimeFileImportSupported(
    'team',
    'user',
    'local_aaaaaaaa_bbbbbbbb',
  ).then(
    () => new Error('accepted'),
    (err: unknown) => err as Error,
  )

  expect(error.message).toContain('Start it and choose the ZIP again')
  expect(error.message).not.toContain('another agent')
})
