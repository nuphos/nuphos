import '@/routes/agent'

import { expect, test } from 'bun:test'

import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useRedis } from '@/lib/test/doubles/redis'

const mirrored: string[] = []

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useAgentRunStore({
  mirrorAgentRunFrame: (_userId: string, _sessionId: string, _streamId: string, frame: string) => {
    mirrored.push(frame)
  },
})

const { appendAgentRunFrame } = await import('./run-frames')
const OMITTED_DELTA = 'data: {"type":"tool-output-delta","omitted":true}\n\n'
const { createAgentRun } = await import('./run-registry')

const runtimeState = (phase: string, emittedAt: number) =>
  `data: ${JSON.stringify({ type: 'runtime-state', snapshot: { phase, commands: ['/help'] }, emittedAt })}\n\n`
const types = (frames: string[]) =>
  frames.map(
    (frame) =>
      (JSON.parse(frame.slice('data: '.length)) as { snapshot?: { phase: string } }).snapshot
        ?.phase ?? '',
  )

// A runtime re-sends its snapshot several times a second, mostly unchanged. A
// repeat tells no client anything new, so it is neither kept nor mirrored.
test('a runtime snapshot identical to the last one is dropped, live and mirrored', () => {
  const run = createAgentRun('user-a', 'session-a', 'stream-a')

  appendAgentRunFrame(run, runtimeState('working', 1))
  appendAgentRunFrame(run, runtimeState('working', 2))
  appendAgentRunFrame(run, runtimeState('tool', 3))
  appendAgentRunFrame(run, runtimeState('working', 4))

  expect(types(run.frames)).toEqual(['working', 'tool', 'working'])
  expect(types(mirrored)).toEqual(['working', 'tool', 'working'])
})

test('tool events between unchanged snapshots leave one snapshot frame', () => {
  const run = createAgentRun('user-b', 'session-b', 'stream-b')
  const tool = (i: number) =>
    `data: ${JSON.stringify({ type: 'tool-input-available', toolCallId: 'call-' + String(i) })}\n\n`

  for (let i = 0; i < 5; i++) {
    appendAgentRunFrame(run, tool(i))
    appendAgentRunFrame(run, runtimeState('working', i))
  }

  expect(run.frames.filter((frame) => frame.includes('"runtime-state"'))).toHaveLength(1)
  expect(run.frames).toHaveLength(6)
})

// The slash commands rarely change during a run, yet every snapshot carried them.
// A client keeps the last list it saw (the desktop remembers it per runtime).
test('a snapshot carries the commands only when they change', () => {
  const run = createAgentRun('user-c', 'session-c', 'stream-c')
  const snapshot = (phase: string, commands: string[]) =>
    `data: ${JSON.stringify({ type: 'runtime-state', snapshot: { phase, commands } })}\n\n`
  const sent = () =>
    run.frames.map(
      (frame) =>
        (JSON.parse(frame.slice('data: '.length)) as { snapshot: { commands?: string[] } }).snapshot
          .commands,
    )

  appendAgentRunFrame(run, snapshot('working', ['/help']))
  appendAgentRunFrame(run, snapshot('tool', ['/help']))
  appendAgentRunFrame(run, snapshot('working', ['/help', '/review']))
  appendAgentRunFrame(run, snapshot('done', ['/help', '/review']))

  expect(sent()).toEqual([['/help'], undefined, ['/help', '/review'], undefined])
})

test('tool-output-delta streams live, bounds per-tool and per-run run.frames, and clears on completion', () => {
  mirrored.length = 0
  const run = createAgentRun('user-d', 'session-d', 'stream-d')
  const received: string[] = []
  let nextIndex = 0

  run.subscribers.add({
    poke: () => {
      while (nextIndex < run.frames.length) received.push(run.frames[nextIndex++]!)
    },
  })

  const chunk = 'x'.repeat(40_000)
  const firstPayload = JSON.stringify({
    type: 'tool-output-delta',
    toolCallId: 't1',
    stream: 'stdout',
    delta: `first-${chunk}`,
  })
  const secondPayload = JSON.stringify({
    type: 'tool-output-delta',
    toolCallId: 't1',
    stream: 'stdout',
    delta: `second-${chunk}`,
  })
  const delta1 = `data: ${firstPayload}\n\n`
  const delta2 = `data: ${secondPayload}\n\n`

  appendAgentRunFrame(run, delta1)
  appendAgentRunFrame(run, delta2)

  // Live subscriber received both full deltas; replayFrame in mirror.ts strips output before Redis.
  expect(received).toEqual([delta1, delta2])
  expect(mirrored).toHaveLength(2)
  // In-memory replay buffer evicted the older delta past 64 KiB without shifting frame indices.
  expect(run.frames).toEqual([OMITTED_DELTA, delta2])

  // Completing the tool releases the remaining live output from run.frames.
  const done = `data: ${JSON.stringify({ type: 'tool-output-available', toolCallId: 't1', output: null })}\n\n`

  appendAgentRunFrame(run, done)
  expect(run.frames).toEqual([OMITTED_DELTA, OMITTED_DELTA, done])

  // Many concurrent tools also stay bounded under the per-run total cap (512 KiB).
  const manyRun = createAgentRun('user-e', 'session-e', 'stream-e')
  const piece = 'y'.repeat(60_000)

  for (let i = 0; i < 20; i++) {
    const frame = JSON.stringify({
      type: 'tool-output-delta',
      toolCallId: `c-${String(i)}`,
      stream: 'stdout',
      delta: piece,
    })

    appendAgentRunFrame(manyRun, `data: ${frame}\n\n`)
  }
  const retainedBytes = manyRun.frames
    .filter((frame) => frame !== OMITTED_DELTA)
    .reduce((sum, frame) => sum + frame.length, 0)

  expect(manyRun.frames).toHaveLength(20)
  expect(retainedBytes).toBeLessThanOrEqual(512 * 1024 + 2048)
})
