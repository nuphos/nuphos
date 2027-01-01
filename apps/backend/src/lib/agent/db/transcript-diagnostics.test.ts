import { expect, test } from 'bun:test'

import { transcriptTurnDiagnostics } from './transcript-diagnostics'
import { compactTranscriptLine } from './transcript-read'

test('legacy interruption at the end of a long transcript remains independently readable', async () => {
  const message = {
    index: 7,
    role: 'assistant' as const,
    parts: [
      { type: 'text', text: 'x'.repeat(10000) },
      {
        type: 'turn-interrupted',
        reason: 'timeout',
        message: 'The agent did not respond in time.',
        createdAt: '2026-10-10T09:37:05.701Z',
      },
    ],
  }

  expect(compactTranscriptLine(message)).toContain('[truncated]')
  expect(await transcriptTurnDiagnostics(message)).toEqual([
    {
      message_index: 7,
      outcome: 'interrupted',
      reason: 'timeout',
      message: 'The agent did not respond in time.',
      recorded_at: '2026-10-10T09:37:05.701Z',
    },
  ])
})

test('structured diagnostics omit arbitrary payloads and survive without prose', async () => {
  const data = {
    streamId: 'run',
    startedAt: '2026-10-10T09:00:00.000Z',
    endedAt: '2026-10-10T09:30:00.000Z',
    elapsedMs: 1800000,
    source: 'runtime',
    error: 'Agent exceeded hard timeout (1800s)',
    authKey: 'secret',
  }
  const result = await transcriptTurnDiagnostics({
    index: 2,
    role: 'assistant' as const,
    parts: [{ type: 'turn-interrupted', reason: 'timeout', diagnostics: data }],
  })

  expect(result[0]?.diagnostics?.error).toBe(data.error)
  expect(JSON.stringify(result)).not.toContain('secret')
  expect(
    await transcriptTurnDiagnostics({
      index: 2,
      role: 'user',
      parts: [{ type: 'data-turn-diagnostics', data }],
    }),
  ).toEqual([])
  expect(
    await transcriptTurnDiagnostics({
      index: 2,
      role: 'assistant',
      parts: [{ type: 'data-turn-diagnostics', data }],
    }),
  ).toEqual([])
})

test('optional fields the driver stored as null still read as a valid record', async () => {
  // The Mongo driver writes an undefined optional field as null.
  const result = await transcriptTurnDiagnostics({
    index: 15,
    role: 'assistant' as const,
    parts: [
      {
        type: 'turn-interrupted',
        reason: 'error',
        diagnostics: {
          streamId: 'run',
          startedAt: '2026-10-15T01:58:07.840Z',
          endedAt: '2026-10-15T01:58:10.273Z',
          elapsedMs: 2433,
          lastOutputAt: null,
          outputSilenceMs: null,
          runtimeId: 'runtime',
          source: 'runtime',
          error: '**Server Error** (code: -32000)\nAuthentication required',
          errorCode: -32603,
          timeoutKind: null,
          timeoutMs: null,
          lastTool: null,
        },
      },
    ],
  })

  expect(result[0]?.diagnostics_unavailable).toBeUndefined()
  expect(result[0]?.diagnostics).toMatchObject({ source: 'runtime', errorCode: -32603 })
  expect(result[0]?.diagnostics).not.toHaveProperty('lastTool')
})

test('transcript diagnostics strip OpenRouter workspace and key management URLs', async () => {
  const raw =
    "Internal error: Prompt tokens limit exceeded: 42000 > 12000. To increase, visit https://openrouter.ai/workspaces/team-a/keys/aaaa1111 and adjust the key's total limit"
  const result = await transcriptTurnDiagnostics({
    index: 4,
    role: 'assistant' as const,
    parts: [
      {
        type: 'turn-interrupted',
        reason: 'error',
        message: raw,
        diagnostics: {
          streamId: 'run',
          startedAt: '2026-10-15T01:58:07.840Z',
          endedAt: '2026-10-15T01:58:10.273Z',
          elapsedMs: 2433,
          source: 'runtime',
          error: raw,
        },
      },
    ],
  })

  expect(result[0]?.message).toContain('https://openrouter.ai')
  expect(result[0]?.message).not.toContain('team-a')
  expect(result[0]?.message).not.toContain('aaaa1111')
  expect(result[0]?.diagnostics?.error).toContain('https://openrouter.ai')
  expect(result[0]?.diagnostics?.error).not.toContain('team-a')
  expect(result[0]?.diagnostics?.error).not.toContain('aaaa1111')
  expect(result[0]?.diagnostics?.error).toContain('Prompt tokens limit exceeded')
})

test('a long notice is cut, and a sealed one stays whole so an app can open it', async () => {
  const envelope = `e2e1.1.${'A'.repeat(3000)}`
  const shown = async (message: string) => {
    const [found] = await transcriptTurnDiagnostics({
      index: 0,
      role: 'assistant' as const,
      parts: [
        {
          type: 'turn-interrupted',
          reason: 'error',
          message,
          diagnostics: {
            streamId: 'run',
            startedAt: '2026-10-10T09:00:00.000Z',
            endedAt: '2026-10-10T09:30:00.000Z',
            elapsedMs: 1800000,
            source: 'runtime',
            error: message,
          },
        },
      ],
    })

    return [found?.message, found?.diagnostics?.error]
  }
  const long = 'It failed. '.repeat(300)

  expect(await shown(long)).toEqual([long.slice(0, 2000), long.slice(0, 2000)])
  expect(await shown(envelope)).toEqual([envelope, envelope])
})
