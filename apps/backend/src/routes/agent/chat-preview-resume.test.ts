import { beforeEach, describe, expect, test } from 'bun:test'

import type { AgentChatBody } from './types'

import { useRedis } from '@/lib/test/doubles/redis'
import { useFakeRuntimeRequests } from '@/lib/test/doubles/runtime-request-store'

const installRedis = useRedis({ redisEnabled: () => false, withRedis: async () => null })

const {
  awaitPreviewDecision,
  listPendingPreviewWaits,
  registerPreviewWait,
  resetLocalPreviewWaits,
} = await import('@/lib/claude-code-preview/decision-waiter')
const { awaitAdoptedPreviewRun, resolvePreviewWaitFromChat } = await import('./chat-preview-resume')
const { withAdoptingStream } = await import('@/lib/agent/run-store')
const { agentRunKey, agentRuns } = await import('./run-registry')

function body(messages: AgentChatBody['messages'], extra: Partial<AgentChatBody> = {}) {
  return { id: 'conv-1', messages, ...extra }
}

beforeEach(() => resetLocalPreviewWaits())

describe('resolvePreviewWaitFromChat', () => {
  test('returns null when nothing is parked', async () => {
    expect(
      await resolvePreviewWaitFromChat({
        userId: 'u1',
        sessionId: 'conv-1',
        streamId: 'st-1',
        body: body([]),
      }),
    ).toBeNull()
  })

  test('a named client-tool continuation hands the tool output and new stream to the waiter', async () => {
    const wait = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'client-tool',
      ref: 'local_exec',
    })
    const resolved = await resolvePreviewWaitFromChat({
      userId: 'u1',
      sessionId: 'conv-1',
      streamId: 'st-2',
      body: body(
        [
          { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'list my files' }] },
          {
            id: 'm2',
            role: 'assistant',
            parts: [
              {
                type: 'tool-local_exec',
                toolCallId: wait.waitId,
                toolName: 'local_exec',
                state: 'output-available',
                output: { stdout: 'a\nb' },
              } as never,
            ],
          },
        ],
        { resumeReason: 'client-tool' },
      ),
    })

    expect(resolved?.waitId).toBe(wait.waitId)
    expect(
      await awaitPreviewDecision({ userId: 'u1', sessionId: 'conv-1', waitId: wait.waitId }),
    ).toMatchObject({
      decision: {
        streamId: 'st-2',
        payload: { resumeReason: 'client-tool', output: { stdout: 'a\nb' } },
      },
    })
  })

  test('a dynamic client-tool continuation hands its output to the matching waiter', async () => {
    const older = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'client-tool',
      ref: 'older_tool',
    })

    await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'client-tool',
      ref: 'newer_tool',
    })

    const resolved = await resolvePreviewWaitFromChat({
      userId: 'u1',
      sessionId: 'conv-1',
      streamId: 'st-dynamic',
      body: body(
        [
          {
            id: 'm2',
            role: 'assistant',
            parts: [
              {
                type: 'dynamic-tool',
                toolCallId: older.waitId,
                toolName: 'older_tool',
                state: 'output-available',
                output: { ok: true },
              } as never,
            ],
          },
        ],
        { resumeReason: 'client-tool' },
      ),
    })

    expect(resolved?.waitId).toBe(older.waitId)
    expect(
      await awaitPreviewDecision({ userId: 'u1', sessionId: 'conv-1', waitId: older.waitId }),
    ).toMatchObject({ decision: { payload: { output: { ok: true } } } })
  })

  test('an approval-responded card resolves to approved/rejected', async () => {
    const wait = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'permission-grant',
    })

    await resolvePreviewWaitFromChat({
      userId: 'u1',
      sessionId: 'conv-1',
      streamId: 'st-3',
      body: body(
        [
          {
            id: 'm2',
            role: 'assistant',
            parts: [
              {
                type: 'tool',
                toolCallId: wait.waitId,
                toolName: 'plan_create',
                state: 'approval-responded',
                approval: { approved: false },
              } as never,
            ],
          },
        ],
        { resumeReason: 'approval-decision' },
      ),
    })
    expect(
      await awaitPreviewDecision({ userId: 'u1', sessionId: 'conv-1', waitId: wait.waitId }),
    ).toMatchObject({ decision: { payload: { decision: 'rejected' } } })
  })

  test('an OpenAB approval card resumes the parked provider request', async () => {
    const wait = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'agent-permission',
      ref: 'tool-dangerous',
    })

    await resolvePreviewWaitFromChat({
      userId: 'u1',
      sessionId: 'conv-1',
      streamId: 'st-openab',
      body: body(
        [
          {
            id: 'm2',
            role: 'assistant',
            parts: [
              {
                type: 'tool',
                toolCallId: 'tool-dangerous',
                toolName: 'Patch MongoDBCommunity',
                state: 'approval-responded',
                approval: { id: `openab:${wait.waitId}`, approved: true, source: 'openab' },
              } as never,
            ],
          },
        ],
        { resumeReason: 'approval-decision' },
      ),
    })

    expect(
      await awaitPreviewDecision({ userId: 'u1', sessionId: 'conv-1', waitId: wait.waitId }),
    ).toMatchObject({
      decision: {
        payload: { decision: 'approved', resumeReason: 'approval-decision' },
        streamId: 'st-openab',
      },
    })
  })

  test('a task or agent token answers no wait, as an approval, a tool result or a reply', async () => {
    const approval = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'agent-permission',
      ref: 'tool-dangerous',
    })
    const clientTool = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'client-tool',
    })
    const sent = (parts: unknown[]) =>
      resolvePreviewWaitFromChat({
        userId: 'u1',
        sessionId: 'conv-1',
        streamId: 'st-agent',
        fromAgent: true,
        body: body([{ id: 'm2', role: 'assistant', parts: parts as never }]),
      })

    expect(
      await sent([
        {
          type: 'tool',
          toolCallId: 'tool-dangerous',
          state: 'approval-responded',
          approval: { id: `openab:${approval.waitId}`, approved: true },
        },
      ]),
    ).toBeNull()
    expect(
      await sent([
        {
          type: 'tool',
          toolCallId: clientTool.waitId,
          state: 'output-available',
          output: { ok: true },
        },
      ]),
    ).toBeNull()
    expect(await sent([{ type: 'text', text: 'go on' }])).toBeNull()
    expect(await listPendingPreviewWaits('u1', 'conv-1')).toHaveLength(2)
  })

  test('a plain user reply resolves the newest wait with its text', async () => {
    const wait = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'agent-permission',
    })

    await resolvePreviewWaitFromChat({
      userId: 'u1',
      sessionId: 'conv-1',
      streamId: 'st-4',
      body: body([{ id: 'm3', role: 'user', parts: [{ type: 'text', text: 'ap-south 就好' }] }]),
    })
    expect(
      await awaitPreviewDecision({ userId: 'u1', sessionId: 'conv-1', waitId: wait.waitId }),
    ).toMatchObject({ decision: { payload: { userMessage: 'ap-south 就好' }, streamId: 'st-4' } })
  })
})

useFakeRuntimeRequests()

describe('resolvePreviewWaitFromChat with the runtime snapshot', () => {
  const answer = body([{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'go' }] }])

  test('a v2 snapshot with no requests skips the runtime request list', async () => {
    await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'permission-grant',
      ref: 'r1',
    })

    expect(
      await resolvePreviewWaitFromChat({
        userId: 'u1',
        sessionId: 'conv-1',
        streamId: 'st-1',
        body: answer,
        snapshot: { state: 'idle', schemaVersion: 2, requests: [] },
      }),
    ).toBeNull()
  })

  test('a snapshot that lists a request still resolves it', async () => {
    const wait = await registerPreviewWait({
      userId: 'u1',
      sessionId: 'conv-1',
      kind: 'permission-grant',
      ref: 'r1',
    })
    const resolved = await resolvePreviewWaitFromChat({
      userId: 'u1',
      sessionId: 'conv-1',
      streamId: 'st-1',
      body: answer,
      snapshot: {
        state: 'active',
        schemaVersion: 2,
        requests: [{ waitId: wait.waitId, kind: 'permission-grant', createdAt: 0 }],
      },
    })

    expect(resolved?.waitId).toBe(wait.waitId)
  })
})

describe('awaitAdoptedPreviewRun', () => {
  test('caps local wait at 1s, marks adopting, and returns null when Redis is enabled and no local run appears', async () => {
    const setCalls: unknown[][] = []

    installRedis({
      redisEnabled: () => true,
      withRedis: ((op: (redis: unknown) => unknown) =>
        Promise.resolve(
          op({
            get: (key: string) =>
              Promise.resolve(key === 'atlas:agentrun-active:u1:s1:reservation' ? 'claim' : null),
            set: (...args: unknown[]) => {
              setCalls.push(args)

              return Promise.resolve('OK')
            },
          }),
        )) as never,
    })
    const startedAt = Date.now()

    expect(await awaitAdoptedPreviewRun('u1', 's1', 'st-remote', 5_000)).toBeNull()
    const elapsedMs = Date.now() - startedAt

    expect(elapsedMs).toBeGreaterThanOrEqual(900)
    expect(elapsedMs).toBeLessThan(2_000)
    expect(setCalls).toHaveLength(1)
    expect(setCalls[0]?.[0]).toBe('atlas:agentrun:u1:st-remote:adopting')
    expect(setCalls[0]?.[1]).toBe('claim')
    expect(setCalls[0]?.[2]).toBe('EX')
    expect(setCalls[0]?.[3]).toBe(4)
  })

  test('still serves a local run adopted within 1s when Redis is enabled', async () => {
    installRedis({ redisEnabled: () => true, withRedis: () => Promise.resolve(null) })
    const key = agentRunKey('u1', 'st-local-400ms')
    const fakeRun = { key, streamId: 'st-local-400ms' } as never
    const timer = setTimeout(() => {
      agentRuns.set(key, fakeRun)
    }, 400)

    try {
      expect(await awaitAdoptedPreviewRun('u1', 's1', 'st-local-400ms', 5_000)).toBe(fakeRun)
    } finally {
      clearTimeout(timer)
      agentRuns.delete(key)
    }
  })

  test('waits past 1s for a local run when Redis is disabled', async () => {
    const key = agentRunKey('u1', 'st-local-delayed')
    const fakeRun = { key, streamId: 'st-local-delayed' } as never
    const timer = setTimeout(() => {
      agentRuns.set(key, fakeRun)
    }, 150)

    try {
      expect(await awaitAdoptedPreviewRun('u1', 's1', 'st-local-delayed', 1_000)).toBe(fakeRun)
    } finally {
      clearTimeout(timer)
      agentRuns.delete(key)
    }
  })
})

describe('withAdoptingStream', () => {
  test('does not block sends or refusals when Redis stalls', async () => {
    installRedis({
      redisEnabled: () => true,
      withRedis: () => new Promise((resolve) => setTimeout(() => resolve(null), 500)),
    })

    const t0 = Date.now()

    await withAdoptingStream('u1', 'st-stalled-ok', (keep) => {
      keep()

      return Promise.resolve()
    })
    await withAdoptingStream('u1', 'st-stalled-refused', () => Promise.resolve())
    expect(Date.now() - t0).toBeLessThan(100)
  })
})
