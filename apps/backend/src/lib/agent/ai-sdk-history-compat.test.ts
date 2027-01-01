// Conversation history persisted before an `ai` major upgrade must still load,
// render and continue after it. The fixtures follow the shapes this backend
// writes today: assistant parts built by the preview accumulator, durable
// `tool` parts in stored transcripts, and the UI stream frames a Nuphos tool
// call publishes. Every expectation is a literal, so a behaviour change in
// either our code or the `ai` runtime shows up as a diff here.
import { readUIMessageStream, tool, validateUIMessages } from 'ai'
import { describe, expect, test } from 'bun:test'
import { z } from 'zod'

import { createPreviewAssistantPartAccumulator } from '@/lib/claude-code-preview/preview-transcript'
import { previewHistoryPreamble } from '@/lib/claude-code-preview/preview-history-preamble'
import { toolModuleFromAiSdkTools } from '@/lib/claude-code-preview/preview-tools/ai-sdk-adapter'
import {
  getFirstUserMessage,
  getUserMessageTexts,
  uiMessagesToTranscript,
} from '@/routes/agent/transcript'
import { partsToText, persistedMessageToUiMessage } from '@/routes/mcp/transcript'

import { liveTurnParts } from './live-turn'

import type { PreviewToolContext } from '@/lib/claude-code-preview/preview-tool-context'
import type { UIMessage } from 'ai'

const ADA = {
  version: 1 as const,
  sender: { type: 'user' as const, id: 'u-ada', displayName: 'Ada' },
  source: 'nuphos' as const,
  sentAt: '2026-09-29T00:00:00.000Z',
}

const ctx: PreviewToolContext = {
  userId: 'user-1',
  teamId: 'team-1',
  sessionId: 'conv-1',
  locale: 'en',
}

/** The assistant reply of one streamed turn, built the way a preview turn builds it. */
function streamedAssistantParts(): UIMessage['parts'] {
  const parts = createPreviewAssistantPartAccumulator()

  parts.appendReasoning('Checking the ')
  parts.appendReasoning('cluster first.')
  parts.appendText('Looking at the ', { messageId: 'msg-a', phase: 'commentary' })
  parts.appendText('nodes.', { messageId: 'msg-a', phase: 'commentary' })
  parts.appendTool('call-ok')
  parts.appendTool('call-fail')
  parts.appendSteering({ id: 'steer-1', text: 'Only the prod cluster, please.', metadata: ADA })
  parts.appendTool('call-running')
  parts.appendText('Two nodes are healthy.', { messageId: 'msg-b', phase: 'final_answer' })

  return parts.materialize([
    {
      toolCallId: 'call-ok',
      toolName: 'list_nodes',
      input: { cluster: 'prod' },
      output: { nodes: ['a', 'b'] },
      startedAt: 1_000,
      completedAt: 2_000,
    },
    {
      toolCallId: 'call-fail',
      toolName: 'describe_node',
      input: { node: 'c' },
      errorText: 'node c not found',
    },
    {
      toolCallId: 'call-running',
      toolName: 'Task',
      input: { prompt: 'dig into logs' },
      subagent: true,
    },
  ])
}

/** The in-memory history of a conversation, before it is written. */
function liveHistory(): UIMessage[] {
  return [
    {
      id: 'm-user-1',
      role: 'user',
      metadata: ADA,
      parts: [
        { type: 'text', text: 'Are my nodes healthy?' },
        { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AAAA' },
      ],
    },
    { id: 'm-assistant-1', role: 'assistant', parts: streamedAssistantParts() },
  ]
}

/** Stored transcript documents as earlier releases wrote them, including legacy `tool-<name>` parts. */
const STORED_LEGACY = [
  {
    messageId: 'm-user-0',
    role: 'user',
    parts: [{ type: 'text', text: 'Rename this chat' }],
  },
  {
    messageId: 'm-assistant-0',
    role: 'assistant',
    parts: [
      { type: 'step-start' },
      {
        type: 'tool-rename_conversation',
        toolCallId: 'legacy-1',
        state: 'output-available',
        input: { title: 'Nodes' },
        output: { ok: true },
      },
      {
        type: 'tool',
        toolName: 'todos',
        toolCallId: 'legacy-2',
        state: 'output-error',
        input: { action: 'list' },
        errorText: 'boom',
      },
      { type: 'turn-interrupted', id: 'i-1', reason: 'cancelled', message: 'stopped' },
      { type: 'text', text: 'Renamed.' },
    ],
  },
]

const frame = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`

function load(messages: ReturnType<typeof uiMessagesToTranscript>): UIMessage[] {
  return messages
    .map((m) =>
      persistedMessageToUiMessage({
        messageId: m.id,
        role: m.role,
        parts: m.parts,
        metadata: m.metadata,
      }),
    )
    .filter((m): m is UIMessage => m !== null)
}

describe('persisted UIMessage history across ai major versions', () => {
  test('a streamed turn keeps its order, tool states and attribution when written', () => {
    const [user, assistant] = uiMessagesToTranscript(liveHistory())

    expect(user).toEqual({
      id: 'm-user-1',
      role: 'user',
      metadata: ADA,
      parts: [
        { type: 'text', text: 'Are my nodes healthy?' },
        {
          type: 'image',
          url: 'data:image/png;base64,AAAA',
          mediaType: 'image/png',
          fileName: 'Image',
        },
      ],
    })
    expect(assistant).toEqual({
      id: 'm-assistant-1',
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: 'Checking the cluster first.' },
        { type: 'text', text: 'Looking at the nodes.', messageId: 'msg-a', phase: 'commentary' },
        {
          type: 'tool',
          toolCallId: 'call-ok',
          toolName: 'list_nodes',
          state: 'output-available',
          input: { cluster: 'prod' },
          output: { nodes: ['a', 'b'] },
          startedAt: 1_000,
          completedAt: 2_000,
        },
        {
          type: 'tool',
          toolCallId: 'call-fail',
          toolName: 'describe_node',
          state: 'output-error',
          input: { node: 'c' },
          errorText: 'node c not found',
        },
        {
          type: 'data-steering',
          data: { id: 'steer-1', text: 'Only the prod cluster, please.', metadata: ADA },
        },
        {
          type: 'tool',
          toolCallId: 'call-running',
          toolName: 'Task',
          state: 'input-available',
          input: { prompt: 'dig into logs' },
          subagent: true,
        },
        {
          type: 'text',
          text: 'Two nodes are healthy.',
          messageId: 'msg-b',
          phase: 'final_answer',
        },
      ],
    })
  })

  test('stored history reloads as UIMessages that the ai runtime accepts', async () => {
    const reloaded = load(uiMessagesToTranscript(liveHistory()))
    const legacy = STORED_LEGACY.map(persistedMessageToUiMessage)

    expect(reloaded[1]?.parts).toEqual([
      { type: 'text', text: 'Looking at the nodes.' },
      {
        type: 'tool-list_nodes',
        toolCallId: 'call-ok',
        state: 'output-available',
        input: { cluster: 'prod' },
        output: { nodes: ['a', 'b'] },
      },
      {
        type: 'tool-describe_node',
        toolCallId: 'call-fail',
        state: 'output-error',
        input: { node: 'c' },
        errorText: 'node c not found',
      },
      {
        type: 'tool-Task',
        toolCallId: 'call-running',
        state: 'input-available',
        input: { prompt: 'dig into logs' },
      },
      { type: 'text', text: 'Two nodes are healthy.' },
    ] as UIMessage['parts'])
    expect(legacy[1]?.parts).toEqual([
      { type: 'step-start' },
      {
        type: 'tool-rename_conversation',
        toolCallId: 'legacy-1',
        state: 'output-available',
        input: { title: 'Nodes' },
        output: { ok: true },
      },
      {
        type: 'tool-todos',
        toolCallId: 'legacy-2',
        state: 'output-error',
        input: { action: 'list' },
        errorText: 'boom',
      },
      { type: 'text', text: 'Renamed.' },
    ] as UIMessage['parts'])

    // The SDK's own schema check is what a client using it would run on load.
    const all = [...legacy.filter((m): m is UIMessage => m !== null), ...reloaded]
    const validated = await validateUIMessages({ messages: all })

    expect(validated).toEqual(all)
  })

  test('reloaded history renders the same text for every surface', () => {
    const reloaded = load(uiMessagesToTranscript(liveHistory()))

    expect(getFirstUserMessage(reloaded)).toBe('Are my nodes healthy?')
    expect(getUserMessageTexts(reloaded)).toEqual(['Are my nodes healthy?'])
    expect(partsToText(reloaded[1]?.parts ?? [])).toBe(
      'Looking at the nodes.Two nodes are healthy.',
    )
  })

  test('a conversation continues from reloaded history with its tool calls in the preamble', () => {
    const reloaded = [
      ...STORED_LEGACY.map(persistedMessageToUiMessage).filter((m): m is UIMessage => m !== null),
      ...load(uiMessagesToTranscript(liveHistory())),
    ]
    const next: UIMessage = {
      id: 'm-user-2',
      role: 'user',
      parts: [{ type: 'text', text: 'And the third node?' }],
    }
    const preamble = previewHistoryPreamble([...reloaded, next])

    expect(preamble).not.toBeNull()
    const recent = preamble!.slice(preamble!.indexOf('Recent turns:\n'))

    expect(recent).toBe(
      [
        'Recent turns:',
        'User: Rename this chat',
        '',
        'Assistant: [tool rename_conversation {"title":"Nodes"}]',
        '[tool todos {"action":"list"}]',
        'Renamed.',
        '',
        'User: <nuphos_message_metadata>',
        JSON.stringify({ ...ADA, messageId: 'm-user-1' }),
        '</nuphos_message_metadata>',
        '',
        'Are my nodes healthy?',
        '',
        'Assistant: Looking at the nodes.',
        '[tool list_nodes {"cluster":"prod"}]',
        '[tool describe_node {"node":"c"}]',
        '[tool Task {"prompt":"dig into logs"}]',
        'Two nodes are healthy.',
      ].join('\n'),
    )
  })

  test('a tool defined with tool() runs through the adapter, and the ai runtime folds its call into the same message', async () => {
    const lookup = tool({
      description: 'Look up a node',
      inputSchema: z.object({ node: z.string(), verbose: z.boolean().default(false) }),
      execute: ({ node, verbose }, { toolCallId }) => ({
        node,
        verbose,
        healthy: node !== 'c',
        sawCallId: toolCallId.startsWith('nuphos-'),
      }),
    })
    const failing = tool({
      description: 'Always fails',
      inputSchema: z.object({}),
      execute: (): { ok: boolean } => {
        throw new Error('backend unavailable')
      },
    })
    const module = toolModuleFromAiSdkTools(
      { lookup, failing },
      { publish: () => Promise.resolve() },
    )

    expect(module.definitions).toEqual([
      {
        name: 'lookup',
        description: 'Look up a node',
        inputSchema: {
          type: 'object',
          properties: { node: { type: 'string' }, verbose: { type: 'boolean', default: false } },
          required: ['node'],
          additionalProperties: false,
        },
      },
      {
        name: 'failing',
        description: 'Always fails',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ])
    const handlers = module.handlers(ctx)
    const ok = await handlers.lookup!({ node: 'a' })
    const bad = await handlers.failing!({})

    expect(ok.isError).toBeFalsy()
    expect(JSON.parse((ok.content[0] as { text: string }).text)).toEqual({
      node: 'a',
      verbose: false,
      healthy: true,
      sawCallId: true,
    })
    expect(bad.isError).toBe(true)
    expect((bad.content[0] as { text: string }).text).toContain('backend unavailable')

    // The frames a turn streams for the runtime's own calls to these two tools.
    const callIds = ['call-1', 'call-2'] as const
    const output = JSON.parse((ok.content[0] as { text: string }).text) as unknown
    const errorText = 'backend unavailable'
    const frames = [
      {
        type: 'tool-input-available',
        toolCallId: callIds[0],
        toolName: 'lookup',
        input: { node: 'a' },
      },
      { type: 'tool-output-available', toolCallId: callIds[0], output },
      { type: 'tool-input-available', toolCallId: callIds[1], toolName: 'failing', input: {} },
      { type: 'tool-output-error', toolCallId: callIds[1], errorText },
    ]

    // Our own live-turn reader, the one read_conversation uses mid-turn.
    expect(liveTurnParts(frames.map(frame))).toEqual([
      {
        type: 'tool',
        id: callIds[0],
        name: 'lookup',
        input: { node: 'a' },
        output: expect.objectContaining({ healthy: true }),
      },
      {
        type: 'tool',
        id: callIds[1]!,
        name: 'failing',
        input: {},
        output: 'backend unavailable',
        failed: true,
      },
    ])

    // The SDK's stream reader over the very same frames, framed as one assistant turn.
    const chunks = [
      { type: 'start', messageId: 'm-assistant-2' },
      { type: 'start-step' },
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', delta: 'Checking ' },
      { type: 'text-delta', id: 't1', delta: 'node a.' },
      { type: 'text-end', id: 't1' },
      ...frames,
      { type: 'finish-step' },
      { type: 'finish' },
    ]
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      },
    })
    let last: UIMessage | undefined

    for await (const message of readUIMessageStream({ stream: stream as never })) last = message

    expect(last?.id).toBe('m-assistant-2')
    expect(
      last?.parts.map((part) => {
        const {
          providerMetadata: _p,
          callProviderMetadata: _c,
          ...rest
        } = part as Record<string, unknown>

        return rest
      }),
    ).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'Checking node a.', state: 'done' },
      {
        type: 'tool-lookup',
        toolCallId: callIds[0],
        state: 'output-available',
        input: { node: 'a' },
        output: { node: 'a', verbose: false, healthy: true, sawCallId: true },
        errorText: undefined,
        preliminary: undefined,
        providerExecuted: undefined,
        title: undefined,
      },
      {
        type: 'tool-failing',
        toolCallId: callIds[1],
        state: 'output-error',
        input: {},
        output: undefined,
        errorText: 'backend unavailable',
        rawInput: undefined,
        providerExecuted: undefined,
        title: undefined,
      },
    ])

    // That streamed message is written and reloaded like any other turn.
    const reloaded = load(uiMessagesToTranscript([last!]))

    expect(reloaded[0]?.parts).toEqual([
      { type: 'step-start' },
      { type: 'text', text: 'Checking node a.' },
      {
        type: 'tool-lookup',
        toolCallId: callIds[0],
        state: 'output-available',
        input: { node: 'a' },
        output: { node: 'a', verbose: false, healthy: true, sawCallId: true },
      },
      {
        type: 'tool-failing',
        toolCallId: callIds[1],
        state: 'output-error',
        input: {},
        errorText: 'backend unavailable',
      },
    ] as UIMessage['parts'])
  })
})
