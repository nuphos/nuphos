import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { UNREADABLE, sealField } from '../vault/envelope.ts'

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const key = Buffer.alloc(32, 0x11)
const sealed = sealField(
  key,
  1,
  { teamId: TEAM, kind: 'message', recordId: 's1', field: 'text' },
  'The venue is booked',
)
let keyLoads = true

mock.module('../account-request.ts', {
  namedExports: { signedIn: async () => ({ signal: new AbortController().signal }) },
})
mock.module('../atlas/client.ts', { namedExports: { call: async () => ({}) } })
mock.module('../vault/team.ts', {
  namedExports: {
    teamKeys: async () => {
      if (!keyLoads) throw new Error('offline')

      return new Map([[1, key]])
    },
  },
})

const { openMessages } = await import('./open-messages.ts')
const message = (text: string) => ({ parts: [{ type: 'text', text }] })
const open = () =>
  openMessages(TEAM, 's1', {
    messages: [message(sealed), message(`It says "${UNREADABLE}"`), message('Good morning')],
  })

test('only a message that could not be opened is marked, and opens on a later read', async () => {
  keyLoads = false
  const failed = (await open()).messages

  assert.deepEqual(
    failed.map((one) => 'unreadable' in one),
    [true, false, false],
  )

  keyLoads = true
  assert.deepEqual((await open()).messages[0], message('The venue is booked'))
})

test('a read that left the messages out is passed on as it is', async () => {
  const detail = { title: sealed } as unknown as { messages: [] }

  assert.equal((await openMessages(TEAM, 's1', detail)).messages, undefined)
})
