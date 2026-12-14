import { expect, spyOn, test } from 'bun:test'

import { messageWrites } from './transcript-message-writes'

import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { createPreviewAssistantPartAccumulator } from '@/lib/claude-code-preview/preview-transcript'
import { capabilities } from '@/lib/identity/encryption'
import * as teamEncryption from '@/lib/team-encryption'

test('a token streamed across chunks is redacted once the message is assembled', async () => {
  const token = await mintPreviewMcpToken({
    userId: 'u1',
    sessionId: 'conv-1',
    teamId: 't1',
    apiOrigin: 'https://backend.test',
  })
  const parts = createPreviewAssistantPartAccumulator()
  const cut = Math.floor(token.length / 2)

  parts.appendText('token: ')
  parts.appendText(token.slice(0, cut))
  parts.appendText(`${token.slice(cut)} done`)

  const writes = await messageWrites(
    {
      sessionId: 'conv-1',
      userId: 'u1',
      teamId: 't1',
      firstMessage: '',
      messages: [{ id: 'm1', role: 'assistant', parts: parts.materialize([]) }],
    } as Parameters<typeof messageWrites>[0],
    { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(0) },
  )
  const stored = JSON.stringify(writes)

  expect(stored).not.toContain(token.slice(0, cut))
  expect(stored).toContain('token: [redacted] done')
})

test('a well-known key an agent printed is redacted inside its own string', async () => {
  const key = 'ghp_abcdefghijklmnopqrstuvwxyz0123'
  const writes = await messageWrites(
    {
      sessionId: 'conv-1',
      userId: 'u1',
      teamId: 't1',
      firstMessage: '',
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          parts: [
            { type: 'text', text: `-----BEGIN PRIVATE KEY-----` },
            { type: 'text', text: `the key is ${key} -----END PRIVATE KEY-----` },
          ],
        },
      ],
    } as Parameters<typeof messageWrites>[0],
    { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(0) },
  )
  const stored = JSON.stringify(writes)

  expect(stored).not.toContain(key)
  expect(stored).toContain('the key is [REDACTED:github-token]')
  // A PEM shape split across two parts is not one match that swallows both.
  expect(stored).toContain('-----BEGIN PRIVATE KEY-----')
})

test("an encrypted team's ciphertext is stored as sealed, even where it looks like a key", async () => {
  const key = 'ghp_abcdefghijklmnopqrstuvwxyz0123'
  // Two of a computer's chunks back to back; base64url can spell a key shape by chance.
  const sealed = `e2e1.1.${'Zm9v'.repeat(15)}-${key}-YmFye2e1.1.${'cXV4'.repeat(15)}`
  const stored = async (state?: 'on') => {
    const team = spyOn(teamEncryption, 'teamCapabilities').mockResolvedValue(capabilities(state))
    const writes = await messageWrites(
      {
        sessionId: 'conv-1',
        userId: 'u1',
        teamId: 't1',
        firstMessage: '',
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            parts: [
              { type: 'text', text: sealed },
              { type: 'text', text: `printed ${key}` },
            ],
          },
        ],
      } as Parameters<typeof messageWrites>[0],
      { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(0) },
    )

    team.mockRestore()

    return JSON.stringify(writes)
  }
  const encrypted = await stored('on')

  expect(encrypted).toContain(sealed)
  expect(encrypted).toContain('printed [REDACTED:github-token]')
  // Nothing seals a plaintext team's text, so text shaped like an envelope hides no key there.
  expect(await stored()).not.toContain(key)
})

test('a long conversation syncs in linear time', async () => {
  // Counts reads of the stored runtime parts instead of timing the sync: the
  // same sync took anywhere from 0.4s to 1.6s on CI runners.
  let reads = 0
  const runtimeToolParts = Array.from({ length: 4000 }, (_, i) => ({
    type: 'tool-exec',
    toolCallId: `t${String(i)}`,
    state: 'output-available',
    get runtimeResult() {
      reads += 1

      return true
    },
  }))
  const readsToSync = async (length: number) => {
    const messages = Array.from({ length }, (_, i) => ({
      id: `m${String(i)}`,
      role: 'assistant' as const,
      parts: [{ type: 'tool-exec', toolCallId: `t${String(i)}`, state: 'input-available' }],
    }))

    reads = 0
    await messageWrites(
      { sessionId: 'conv-1', userId: 'u1', teamId: 't1', firstMessage: '', messages } as Parameters<
        typeof messageWrites
      >[0],
      { attribution: new Map(), runtimeToolParts, storedAt: new Map(), now: new Date(0) },
    )

    return reads
  }

  const reads1000 = await readsToSync(1000)

  // Rebuilding the tool-result map per message read every stored part again for each message.
  expect(reads1000).toBeGreaterThan(0)
  expect(await readsToSync(2000)).toBe(reads1000)
})
