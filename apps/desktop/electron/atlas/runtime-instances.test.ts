// The answer to an agent's sign-in, as it leaves this app.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

const sealedFor: unknown[][] = []
const noted: unknown[][] = []
const bodies: unknown[] = []

mock.module('./client.ts', {
  namedExports: {
    call: async (_method: string, _path: string, body?: unknown) => {
      bodies.push(body)
    },
  },
})
mock.module('../vault/conversation.ts', {
  namedExports: {
    sealSettings: async (...args: unknown[]) => {
      sealedFor.push(args)

      return args[0] === 'plain' ? args[4] : { sealed: 'envelope' }
    },
  },
})
mock.module('../vault/device-settings.ts', {
  namedExports: { noteAnswer: (...args: unknown[]) => noted.push(args) },
})

const { submitRuntimeLoginCode } = await import('./runtime-instances.ts')

test('a sign-in answer is sealed for the computer and agent the runtime id names', async () => {
  for (const id of ['local_u1_mac', 'local_u1_mac_codex', 'local_u1_mac_codex_work']) {
    await submitRuntimeLoginCode('t1', id, 'try-1', 'the code')
  }

  assert.deepEqual(
    sealedFor,
    ['claude-code', 'codex', 'work'].map((agent) => [
      't1',
      'mac',
      'answerSignIn',
      agent,
      { code: 'the code' },
    ]),
  )
  assert.deepEqual(bodies, Array(3).fill({ sealed: 'envelope', attemptId: 'try-1' }))
})

test('an answer that leaves as it was given is noted for the computer it goes to', async () => {
  await submitRuntimeLoginCode('t1', 'local_u1_mac_codex', 'try-1', 'the code')
  assert.deepEqual(noted, [])
  await submitRuntimeLoginCode('plain', 'local_u1_mac_codex', 'try-1', 'the code')
  assert.deepEqual(noted, [['mac', 'codex', 'the code']])
})
