import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { localProviders } from './custom-provider-local.ts'

import type { LocalRuntimeController } from './controller.ts'
import type { KeyStore } from './custom-provider.ts'

test('a saved custom ACP is listed, and removing it removes the runtime (#6501)', async () => {
  const asked: unknown[] = []
  const controller = {
    state: () => ({ userId: 'alice', instances: [] }),
    instanceRequest: async (request: unknown) => {
      asked.push(request)
    },
  } as unknown as LocalRuntimeController
  const providers = localProviders(
    () => mkdtempSync(path.join(tmpdir(), 'custom-acp-')),
    {} as KeyStore,
    () => controller,
  )

  await providers.setAgent({ command: '/usr/bin/env' })
  await providers.setAgent(null)
  assert.deepEqual(asked, [
    { method: 'adopt', provider: 'custom' },
    { method: 'remove', provider: 'custom' },
  ])
})
