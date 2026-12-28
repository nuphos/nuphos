import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { TeamKeyStatus, VaultStatus } from '../../types/vault.ts'

mock.module('../../api.ts', { namedExports: { api: {} } })
const { teamKeyQuery, vaultStatusQuery } = await import('./vault.ts')

const device = (id: string, state: 'pending' | 'enrolled') => ({
  id,
  name: id,
  state,
  fingerprint: 'AAAA',
})
const interval = (data: VaultStatus | undefined) => {
  const { refetchInterval } = vaultStatusQuery('u1')

  assert.equal(typeof refetchInterval, 'function')

  return (refetchInterval as (q: unknown) => number | false)({ state: { data } })
}

test('the status is polled while this computer waits for approval from another device', () => {
  const others = [device('cli', 'enrolled')]

  assert.ok(interval({ thisDeviceId: 'me', devices: [...others, device('me', 'pending')] }))
  assert.equal(
    interval({ thisDeviceId: 'me', devices: [...others, device('me', 'enrolled')] }),
    false,
  )
  assert.equal(interval({ thisDeviceId: null, devices: others }), false)
  assert.equal(interval(undefined), false)
})

test('the team key is polled only while this computer waits for it', () => {
  const { refetchInterval } = teamKeyQuery('t1')
  const every = (thisRecipientId: string | null, state: 'pending' | 'approved') =>
    (refetchInterval as (q: unknown) => number | false)({
      state: {
        data: { thisRecipientId, recipients: [{ id: 'me', state }] } as TeamKeyStatus,
      },
    })

  assert.ok(every('me', 'pending'))
  assert.equal(every('me', 'approved'), false)
  assert.equal(every(null, 'pending'), false)
})
