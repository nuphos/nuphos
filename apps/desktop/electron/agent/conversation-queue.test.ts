import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { UNREADABLE, sealField } from '../vault/envelope.ts'

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const key = Buffer.alloc(32, 0x11)
const seal = (text: string) =>
  sealField(key, 1, { teamId: TEAM, kind: 'message', recordId: 's1', field: 'text' }, text)
const sealed = seal('run the report')
const words = `It says "${UNREADABLE}"`

mock.module('../account-request.ts', {
  namedExports: { signedIn: async () => ({ signal: new AbortController().signal }) },
})
mock.module('../atlas/client.ts', { namedExports: { call: async () => ({}) } })
let keyLoads = true

mock.module('../vault/team.ts', {
  namedExports: {
    teamKeys: async () => {
      if (!keyLoads) throw new Error('offline')

      return new Map([[1, key]])
    },
  },
})
mock.module('./http.ts', {
  namedExports: {
    teamQuery: () => '',
    callJson: async (method: string) =>
      method === 'GET'
        ? {
            messages: [
              { id: 'q1', text: sealed },
              { id: 'q2', text: seal(words), unreadable: true },
            ],
            held: { reason: 'usage_limit' },
          }
        : { ok: true, text: sealed },
  },
})

const { listConversationQueue, unqueueMessage } = await import('./conversation-queue.ts')

test('a message that cannot be opened is marked, and opens on a later read', async () => {
  keyLoads = false
  const failed = (await listConversationQueue('s1', TEAM)).messages[0]

  assert.equal(failed.unreadable, true)

  keyLoads = true
  const read = (await listConversationQueue('s1', TEAM)).messages[0]

  assert.equal(read.unreadable, false)
  assert.equal(read.text, 'run the report')
})

test('a waiting message that opened is not marked for its words, nor as the server sent it', async () => {
  const { text, unreadable } = (await listConversationQueue('s1', TEAM)).messages[1]

  assert.deepEqual({ text, unreadable }, { text: words, unreadable: false })
})

test('a sealed waiting message is listed and taken back as its text', async () => {
  const queue = await listConversationQueue('s1', TEAM)

  assert.equal(queue.messages[0].text, 'run the report')
  assert.equal(queue.held?.reason, 'usage_limit')
  assert.equal((await unqueueMessage('s1', 'q1', TEAM)).text, 'run the report')
})
