import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { UNREADABLE, sealField } from '../vault/envelope.ts'

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const key = Buffer.alloc(32, 0x11)
const seal = (text: string) =>
  sealField(key, 1, { teamId: TEAM, kind: 'message', recordId: 's1', field: 'text' }, text)
const sealed = seal('The venue is booked')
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
const message = (text: string): { parts: unknown[]; unreadable?: boolean } => ({
  parts: [{ type: 'text', text }],
})
const open = () =>
  openMessages(TEAM, 's1', {
    messages: [message(sealed), message(`It says "${UNREADABLE}"`), message('Good morning')],
  })

test('only a message that could not be opened is marked, and opens on a later read', async () => {
  keyLoads = false
  const failed = (await open()).messages

  assert.deepEqual(
    failed.map((one) => one.unreadable),
    [true, false, false],
  )

  keyLoads = true
  assert.deepEqual((await open()).messages[0], {
    ...message('The venue is booked'),
    unreadable: false,
  })
})

test('a message that opened is not marked for its words, nor as the server sent it', async () => {
  keyLoads = true
  const words = `It says "${UNREADABLE}"`
  const marked = (text: string) => ({ ...message(text), unreadable: true })
  const read = (...messages: ReturnType<typeof marked>[]) => openMessages(TEAM, 's1', { messages })
  const plain = { ...message('Good morning'), unreadable: false }

  assert.deepEqual((await read(marked(seal(words)), marked('Good morning'))).messages, [
    { ...message(words), unreadable: false },
    plain,
  ])
  // A page with nothing sealed in it.
  assert.deepEqual((await read(marked('Good morning'))).messages, [plain])
})

test('a read that left the messages out is passed on as it is', async () => {
  const detail = { title: sealed } as unknown as { messages: [] }

  assert.equal((await openMessages(TEAM, 's1', detail)).messages, undefined)
})
