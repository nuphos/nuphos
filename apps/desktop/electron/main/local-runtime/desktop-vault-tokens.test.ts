import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { buildAtlasError } from '../../atlas/error.ts'

let shared: () => Promise<unknown> = () =>
  Promise.resolve({ vaults: ['u1'], items: [{ userId: 'u1', name: 'Bob', item: 'claude' }] })
const asked: unknown[][] = []

mock.module('../../vault/computer.ts', {
  namedExports: {
    sharedWithComputer: (...args: unknown[]) => {
      asked.push(args)

      return shared()
    },
    sharedItem: (name: string, owner: string, computer: string) =>
      Promise.resolve(`${name}:${owner}:${computer}`),
  },
})
const { desktopVault } = await import('./desktop-vault-tokens.ts')

test('Desktop reads what is shared with its computer, its owner’s included', async () => {
  const vault = desktopVault(() => 'mac-1')

  assert.deepEqual(await vault.list(), {
    vaults: ['u1'],
    items: [{ userId: 'u1', name: 'Bob', item: 'claude' }],
  })
  assert.deepEqual(asked, [['mac-1']])
  assert.equal(await vault.read({ owner: 'u1', item: 'claude' }), 'claude:u1:mac-1')
  // This device not in a vault, or removed from it: nothing is shared.
  shared = () => Promise.reject(buildAtlasError('Device not found', 'not_found'))
  assert.deepEqual(await vault.list(), { vaults: [], items: [] })
  // Offline: the listing fails, and so does the request that asked for it.
  shared = () => Promise.reject(new Error('fetch failed'))
  await assert.rejects(vault.list(), /fetch failed/u)
})
