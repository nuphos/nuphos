import '@/routes/agent'

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import * as lifecycleModule from '@/lib/lifecycle'
import * as metricsModule from '@/otel/metrics'

import {
  appendAgentRunDone,
  appendAgentRunError,
  appendAgentRunPhase,
  appendAgentRunTurnComplete,
  appendAgentRunTurnPaused,
  finishAgentRun,
} from './run-frames'
import { agentRuns, createAgentRun, registerAgentRun } from './run-registry'
import { RUN_FRAME_STALL_MS, sweepStalledAgentRuns } from './run-stall'

type RecordedOp = {
  value: number
  attrs?: Record<string, unknown>
}

const FORBIDDEN_ATTRS = ['user_id', 'team_id', 'session_id', 'stream_id', 'request_id']

function createFakeRegistry() {
  const active: RecordedOp[] = []
  const duration: RecordedOp[] = []
  const phaseDuration: RecordedOp[] = []
  const outcomes: RecordedOp[] = []
  const base = metricsModule.metricsRegistry()

  const registry: ReturnType<typeof metricsModule.metricsRegistry> = {
    ...base,
    agentRunActive: {
      add(value: number, attrs?: Record<string, unknown>) {
        active.push({ value, attrs })
      },
    },
    agentRunDuration: {
      record(value: number, attrs?: Record<string, unknown>) {
        duration.push({ value, attrs })
      },
    },
    agentRunPhaseDuration: {
      record(value: number, attrs?: Record<string, unknown>) {
        phaseDuration.push({ value, attrs })
      },
    },
    agentRunOutcomes: {
      add(value: number, attrs?: Record<string, unknown>) {
        outcomes.push({ value, attrs })
      },
    },
  }

  return { registry, active, duration, phaseDuration, outcomes }
}

function assertLowCardinality(ops: RecordedOp[]) {
  for (const op of ops) {
    for (const key of FORBIDDEN_ATTRS) {
      expect(op.attrs).not.toHaveProperty(key)
    }
  }
}

describe('agent run OpenTelemetry metrics', () => {
  let fake: ReturnType<typeof createFakeRegistry>
  let spy: ReturnType<typeof spyOn>

  beforeEach(() => {
    agentRuns.clear()
    fake = createFakeRegistry()
    spy = spyOn(metricsModule, 'metricsRegistry').mockReturnValue(fake.registry)
  })

  afterEach(() => {
    spy.mockRestore()
    for (const run of agentRuns.values()) run.releaseOwnership()
    agentRuns.clear()
  })

  test('tracks balanced active count, phase durations including final phase, total duration, and outcome', () => {
    const run = createAgentRun('user-1', 'session-1', 'stream-1', {
      requestId: 'req-1',
      userId: 'user-1',
      sessionId: 'session-1',
      teamId: 'team-1',
      streamId: 'stream-1',
      route: '/agent/chat',
      method: 'POST',
    })

    registerAgentRun(run)
    appendAgentRunPhase(run, 'request-accepted')
    run.phaseStartedAt = Date.now() - 250
    appendAgentRunPhase(run, 'connecting-model')
    run.phaseStartedAt = Date.now() - 150
    appendAgentRunTurnComplete(run)
    appendAgentRunDone(run)
    finishAgentRun(run)

    expect(fake.active).toEqual([
      { value: 1, attrs: { runtime_owned: false } },
      { value: -1, attrs: { runtime_owned: false } },
    ])
    expect(fake.phaseDuration).toHaveLength(2)
    expect(fake.phaseDuration[0]?.attrs).toEqual({ phase: 'request-accepted' })
    expect(fake.phaseDuration[0]?.value).toBeGreaterThanOrEqual(0.2)
    expect(fake.phaseDuration[1]?.attrs).toEqual({ phase: 'connecting-model' })
    expect(fake.phaseDuration[1]?.value).toBeGreaterThanOrEqual(0.1)
    expect(fake.duration).toHaveLength(1)
    expect(fake.duration[0]?.value).toBeGreaterThanOrEqual(0)
    expect(fake.duration[0]?.attrs).toEqual({
      runtime_owned: false,
      wake_source: 'user',
      outcome: 'completed',
    })
    expect(fake.outcomes).toEqual([
      { value: 1, attrs: { runtime_owned: false, wake_source: 'user', outcome: 'completed' } },
    ])
    assertLowCardinality([
      ...fake.active,
      ...fake.duration,
      ...fake.phaseDuration,
      ...fake.outcomes,
    ])
  })

  test('records rejected_draining with consistent low-cardinality attrs without incrementing active count', () => {
    const run = createAgentRun('user-2', 'session-2', 'stream-2', undefined, {
      internalWoken: true,
    })
    const drainingSpy = spyOn(lifecycleModule, 'isShuttingDown').mockReturnValue(true)

    try {
      expect(() => registerAgentRun(run)).toThrow()
    } finally {
      drainingSpy.mockRestore()
    }
    expect(fake.active).toHaveLength(0)
    expect(fake.outcomes).toEqual([
      {
        value: 1,
        attrs: { runtime_owned: false, wake_source: 'internal', outcome: 'rejected_draining' },
      },
    ])
    assertLowCardinality(fake.outcomes)
  })

  test('decrements active once on duplicate finish and classifies synthesized terminals', () => {
    const run = createAgentRun('user-3', 'session-3', 'stream-3', undefined, {
      channelWoken: true,
    })

    registerAgentRun(run)
    finishAgentRun(run, 'stopped-by-user')
    finishAgentRun(run, 'stopped-by-user')

    expect(fake.active).toEqual([
      { value: 1, attrs: { runtime_owned: false } },
      { value: -1, attrs: { runtime_owned: false } },
    ])
    expect(fake.outcomes).toEqual([
      {
        value: 1,
        attrs: {
          runtime_owned: false,
          wake_source: 'channel',
          outcome: 'terminal_synthesized',
        },
      },
    ])
    assertLowCardinality([...fake.active, ...fake.duration, ...fake.outcomes])
  })

  test('records stalled outcome and stuck phase duration when sweepStalledAgentRuns ends a silent run', () => {
    const run = createAgentRun('user-4', 'session-4', 'stream-4', undefined, {
      triggerWoken: true,
    })

    registerAgentRun(run)
    appendAgentRunPhase(run, 'saving-turn')
    run.phaseStartedAt = Date.now() - 300
    run.lastFrameAt = Date.now() - RUN_FRAME_STALL_MS - 1

    expect(sweepStalledAgentRuns()).toBe(1)
    expect(fake.active).toEqual([
      { value: 1, attrs: { runtime_owned: false } },
      { value: -1, attrs: { runtime_owned: false } },
    ])
    expect(fake.phaseDuration).toHaveLength(1)
    expect(fake.phaseDuration[0]?.attrs).toEqual({ phase: 'saving-turn' })
    expect(fake.phaseDuration[0]?.value).toBeGreaterThanOrEqual(0.25)
    expect(fake.outcomes).toEqual([
      { value: 1, attrs: { runtime_owned: false, wake_source: 'trigger', outcome: 'stalled' } },
    ])
  })

  test('records paused outcome on RunHandoff/aborted paused turn and records final phase', () => {
    const run = createAgentRun('user-5', 'session-5', 'stream-5')

    registerAgentRun(run)
    appendAgentRunPhase(run, 'saving-turn')
    run.phaseStartedAt = Date.now() - 120
    run.abortController.abort(new lifecycleModule.RunHandoff('backend shutdown'))
    appendAgentRunTurnPaused(run, 'shutdown')
    appendAgentRunDone(run)
    finishAgentRun(run)

    expect(fake.phaseDuration).toHaveLength(1)
    expect(fake.phaseDuration[0]?.attrs).toEqual({ phase: 'saving-turn' })
    expect(fake.phaseDuration[0]?.value).toBeGreaterThanOrEqual(0.1)
    expect(fake.outcomes).toEqual([
      { value: 1, attrs: { runtime_owned: false, wake_source: 'user', outcome: 'paused' } },
    ])
  })

  test('records aborted outcome when Stop aborts and closes with a turn-complete frame', () => {
    const run = createAgentRun('user-6', 'session-6', 'stream-6')

    registerAgentRun(run)
    appendAgentRunPhase(run, 'connecting-model')
    run.phaseStartedAt = Date.now() - 120
    run.abortController.abort()
    appendAgentRunTurnComplete(run)
    appendAgentRunDone(run)
    finishAgentRun(run)

    expect(fake.phaseDuration).toHaveLength(1)
    expect(fake.phaseDuration[0]?.attrs).toEqual({ phase: 'connecting-model' })
    expect(fake.phaseDuration[0]?.value).toBeGreaterThanOrEqual(0.1)
    expect(fake.outcomes).toEqual([
      { value: 1, attrs: { runtime_owned: false, wake_source: 'user', outcome: 'aborted' } },
    ])
  })

  test('records failed outcome when an error path appends error and done without a turn frame', () => {
    const run = createAgentRun('user-7', 'session-7', 'stream-7')

    registerAgentRun(run)
    appendAgentRunError(run, new Error('runtime failed'))
    appendAgentRunDone(run)
    finishAgentRun(run)

    expect(fake.outcomes).toEqual([
      { value: 1, attrs: { runtime_owned: false, wake_source: 'user', outcome: 'failed' } },
    ])
  })

  test('keeps active series attributes identical when a person joins a trigger run', () => {
    const run = createAgentRun('user-8', 'session-8', 'stream-8', undefined, {
      triggerWoken: true,
    })

    registerAgentRun(run)
    delete run.triggerWoken
    finishAgentRun(run)

    expect(fake.active).toEqual([
      { value: 1, attrs: { runtime_owned: false } },
      { value: -1, attrs: { runtime_owned: false } },
    ])
    expect(fake.active[0]?.attrs).toEqual(fake.active[1]?.attrs)
  })
})
