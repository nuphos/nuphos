import assert from 'node:assert/strict'
import { before, beforeEach, mock, test } from 'node:test'

import { isEnvelope } from '../vault/envelope.ts'

import { mockTeamKeys } from './team-keys.test-helper.ts'
import { IMPORT_CHUNK_BYTES } from './transcript-import.ts'

import type { syncConversationTranscript as SyncFn } from './conversations.ts'

const calls: { method: string; path: string; body: Record<string, unknown> }[] = []
let syncConversationTranscript: typeof SyncFn

before(async () => {
  mockTeamKeys()
  mock.module('./http.ts', {
    namedExports: {
      AtlasHttpError: class AtlasHttpError extends Error {
        status = 500
        code?: string
        details?: unknown
      },
      callJson: async (method: string, path: string, body: Record<string, unknown>) => {
        calls.push({ method, path, body })

        return { ok: true }
      },
      teamQuery: (teamId?: string) => (teamId ? `?teamId=${teamId}` : ''),
    },
  })
  ;({ syncConversationTranscript } = await import('./conversations.ts'))
})

beforeEach(() => {
  calls.length = 0
})

test('import sends workspace and permissionMode only on the first chunk', async () => {
  const large = {
    id: 'm1',
    role: 'user' as const,
    parts: [{ type: 'text', text: 'x'.repeat(IMPORT_CHUNK_BYTES) }],
  }
  const second = {
    id: 'm2',
    role: 'assistant' as const,
    parts: [{ type: 'text', text: 'reply' }],
  }

  await syncConversationTranscript({
    sessionId: 'fork-1',
    agentRuntime: 'claude-code',
    runtimeId: 'local-1',
    teamId: 'team',
    title: 'Project task',
    messages: [large, second],
    import: true,
    workspace: { kind: 'folder', path: '/Users/dev/project' },
    permissionMode: 'bypass',
  })

  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0]?.body.workspace, { kind: 'folder', path: '/Users/dev/project' })
  assert.equal(calls[0]?.body.permissionMode, 'bypass')
  assert.equal(calls[0]?.body.baseIndex, undefined)
  assert.equal(calls[1]?.body.workspace, undefined)
  assert.equal(calls[1]?.body.permissionMode, undefined)
  assert.equal(calls[1]?.body.baseIndex, 1)
})

test('an encrypted team uploads a fork or a sync only as ciphertext, its title too', async () => {
  const messages = [
    { id: 'm1', role: 'user' as const, parts: [{ type: 'text', text: 'Project secret' }] },
  ]
  const args = { sessionId: 'fork-2', teamId: 'sealed-team', title: 'Project task', messages }

  await syncConversationTranscript({ ...args, import: true })
  await syncConversationTranscript(args)

  assert.equal(calls.length, 2)
  for (const { body } of calls) {
    const [sent] = body.messages as typeof messages

    assert.match(String(body.title), /^sealed-for:name:e2e1\./u)
    assert.ok(isEnvelope(sent!.parts[0]!.text))
    assert.doesNotMatch(JSON.stringify(body), /Project/u)
  }
})
