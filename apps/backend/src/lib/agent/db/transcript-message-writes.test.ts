import { expect, test } from 'bun:test'

import { messageWrites } from './transcript-message-writes'

import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { createPreviewAssistantPartAccumulator } from '@/lib/claude-code-preview/preview-transcript'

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

const onOwnLines = (value: string) => `$ show\n${value}\n\t${value}`

// The provider rules, such as npm's, look for a boundary that a JSON escape hides.
test.each([
  ['github-token', 'ghp_abcdefghijklmnopqrstuvwxyz0123'],
  ['aws-access-key-id', `AKIA${'A1B2'.repeat(4)}`],
  ['npm', `npm_${'a1B2'.repeat(9)}`],
  ['openrouter', `sk-or-v1-${'0123456789abcdef'.repeat(4)}`],
])('a %s key on its own line is redacted', async (kind, key) => {
  const sync = {
    sessionId: 'conv-1',
    userId: 'u1',
    teamId: 't1',
    firstMessage: '',
    messages: [{ id: 'm1', role: 'assistant', parts: [{ type: 'text', text: onOwnLines(key) }] }],
  } as Parameters<typeof messageWrites>[0]
  const writes = await messageWrites(sync, {
    attribution: new Map(),
    runtimeToolParts: [],
    storedAt: new Map(),
    now: new Date(0),
  })

  expect(writes).toMatchObject([
    { updateOne: { update: { $set: { parts: [{ text: onOwnLines(`[REDACTED:${kind}]`) }] } } } },
  ])
})

test("a computer's sealed chunks are stored whole, and a key dressed as one is not", async () => {
  const key = 'ghp_abcdefghijklmnopqrstuvwxyz0123'
  const sealed = `e2e1.1.${'Zm9v'.repeat(48)}e2e1.1.${'cXV4'.repeat(48)}`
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
            { type: 'text', text: `e2e1.1.${key}${'A'.repeat(30)}` },
          ],
        },
      ],
    } as Parameters<typeof messageWrites>[0],
    { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(0) },
  )
  const stored = JSON.stringify(writes)

  expect(stored).toContain(sealed)
  expect(stored).not.toContain(key)
})

test('a secret known only by its field name is redacted in a stored tool input', async () => {
  const secret = 'MadeUpValue0123456789abcdefghijklmnopqrs'
  const token = 'AnotherMadeUpValue0123456789abcdefghijkl'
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
            { type: 'tool-exec', toolCallId: 't1', input: { SecretAccessKey: secret } },
            {
              type: 'dynamic-tool',
              toolCallId: 't2',
              input: { Credentials: [{ SessionToken: token }] },
            },
          ],
        },
      ],
    } as Parameters<typeof messageWrites>[0],
    { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(0) },
  )
  const stored = JSON.stringify(writes)

  expect(stored).not.toContain(secret)
  expect(stored).not.toContain(token)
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

test('the text a message carries about itself is masked as it is stored', async () => {
  const key = 'ghp_abcdefghijklmnopqrstuvwxyz0123'
  const metadata = {
    version: 1,
    source: 'nuphos',
    sentAt: '2026-01-01T00:00:00.000Z',
    sender: { type: 'user', id: 'u1', displayName: `Sender ${key}` },
    replyTo: { authorName: 'Someone', text: `quoted ${key}` },
  }
  const writes = await messageWrites(
    {
      sessionId: 'conv-1',
      userId: 'u1',
      teamId: 't1',
      firstMessage: '',
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'ok' }], metadata }],
    } as Parameters<typeof messageWrites>[0],
    { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(0) },
  )

  expect(writes[0]!.updateOne.update.$set).toMatchObject({
    metadata: {
      sender: { id: 'u1', displayName: 'Sender [REDACTED:github-token]' },
      replyTo: { text: 'quoted [REDACTED:github-token]' },
    },
  })
})

test('a key shape is redacted when only a property name carries it', async () => {
  const key = 'ghp_abcdefghijklmnopqrstuvwxyz0123'
  const writes = await messageWrites(
    {
      sessionId: 'conv-1',
      userId: 'u1',
      teamId: 't1',
      firstMessage: '',
      messages: [
        { id: 'm1', role: 'assistant', parts: [{ type: 'tool-x', input: { [key]: 'ok' } }] },
      ],
    } as Parameters<typeof messageWrites>[0],
    { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(0) },
  )
  const stored = JSON.stringify(writes)

  expect(stored).not.toContain(key)
  expect(stored).toContain('[REDACTED:github-token]')
})
