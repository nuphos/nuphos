import { RunHandoff } from '@/lib/lifecycle'
import { metricsRegistry } from '@/otel/metrics'

import {
  AGENT_RUN_STALL_REASON,
  AGENT_TURN_COMPLETE_EVENT,
  AGENT_TURN_PAUSED_EVENT,
} from './constants'

import type { AgentRun } from './types'

export type AgentRunMetricOutcome =
  'completed' | 'paused' | 'aborted' | 'stalled' | 'terminal_synthesized' | 'failed'

function wakeSource(run: AgentRun): 'user' | 'channel' | 'trigger' | 'internal' {
  if (run.channelWoken) return 'channel'
  if (run.triggerWoken) return 'trigger'
  if (run.internalWoken) return 'internal'

  return 'user'
}

function runMetricAttrs(run: AgentRun) {
  return {
    runtime_owned: Boolean(run.runtimeOwned),
    wake_source: wakeSource(run),
  }
}

export function recordAgentRunRegistered(run: AgentRun): void {
  metricsRegistry().agentRunActive.add(1, { runtime_owned: Boolean(run.runtimeOwned) })
}

export function recordAgentRunRejectedDraining(run: AgentRun): void {
  metricsRegistry().agentRunOutcomes.add(1, {
    ...runMetricAttrs(run),
    outcome: 'rejected_draining',
  })
}

export function recordAgentRunPhase(previousPhase: string | undefined, durationMs: number): void {
  if (previousPhase === undefined || durationMs < 0) return

  metricsRegistry().agentRunPhaseDuration.record(durationMs / 1000, { phase: previousPhase })
}

export function agentRunFrameType(frame: string): string | undefined {
  if (frame.startsWith(':')) return 'comment'
  if (!frame.startsWith('data: ')) return undefined
  try {
    const payload = JSON.parse(frame.slice('data: '.length).trimEnd()) as { type?: unknown }

    return typeof payload.type === 'string' ? payload.type : undefined
  } catch {
    return 'malformed'
  }
}

/**
 * Which outcome an agent run is counted under, in precedence order:
 *
 * 1. `stalled` — the stall sweeper ended a silent producer (`AGENT_RUN_STALL_REASON`).
 * 2. `aborted` — Stop closes the run with a turn-complete frame, so inspect the
 *    abort signal before the frames. A `RunHandoff` shutdown also aborts, but
 *    its paused turn resumes, so it is not counted here.
 * 3. `terminal_synthesized` — the producer emitted no terminal turn frame, so
 *    `finishAgentRun` had to synthesize the pause/done pair.
 * 4. `paused` / `completed` — the last terminal turn frame the producer emitted.
 * 5. `failed` — no terminal turn frame and no abort; failure paths append an
 *    error and done without a normal turn frame.
 */
export function classifyRunOutcome(
  run: AgentRun,
  terminalPauseReason: string,
  synthesized: boolean,
): AgentRunMetricOutcome {
  if (terminalPauseReason === AGENT_RUN_STALL_REASON) return 'stalled'
  const { signal } = run.abortController

  if (signal.aborted && !(signal.reason instanceof RunHandoff)) return 'aborted'
  if (synthesized) return 'terminal_synthesized'
  for (let i = run.frames.length - 1; i >= 0; i -= 1) {
    const frame = run.frames[i]

    if (frame === undefined) continue
    const frameType = agentRunFrameType(frame)

    if (frameType === AGENT_TURN_PAUSED_EVENT) return 'paused'
    if (frameType === AGENT_TURN_COMPLETE_EVENT) return 'completed'
  }

  return 'failed'
}

export function recordAgentRunFinished(
  run: AgentRun,
  outcome: AgentRunMetricOutcome,
  durationMs: number,
  now: number = Date.now(),
): void {
  const attrs = runMetricAttrs(run)

  recordAgentRunPhase(run.currentPhase, now - (run.phaseStartedAt ?? run.createdAt))
  metricsRegistry().agentRunActive.add(-1, { runtime_owned: Boolean(run.runtimeOwned) })
  metricsRegistry().agentRunDuration.record(Math.max(0, durationMs) / 1000, { ...attrs, outcome })
  metricsRegistry().agentRunOutcomes.add(1, { ...attrs, outcome })
}
