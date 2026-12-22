import { metricsRegistry } from '@/otel/metrics'

import {
  AGENT_RUN_STALL_REASON,
  AGENT_TURN_COMPLETE_EVENT,
  AGENT_TURN_PAUSED_EVENT,
} from './constants'

import type { AgentRun } from './types'

export type AgentRunMetricOutcome =
  'completed' | 'paused' | 'aborted' | 'stalled' | 'terminal_synthesized'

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
  metricsRegistry().agentRunActive.add(1, runMetricAttrs(run))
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

// Outcome precedence: stalled (watchdog) > terminal_synthesized (missing
// producer terminal frame) > paused/completed turn frame > aborted (no
// terminal turn frame emitted) > completed fallback.
export function classifyRunOutcome(
  run: AgentRun,
  terminalPauseReason: string,
  synthesized: boolean,
  readFrameType: (frame: string) => string | undefined,
): AgentRunMetricOutcome {
  if (terminalPauseReason === AGENT_RUN_STALL_REASON) return 'stalled'
  if (synthesized) return 'terminal_synthesized'
  for (let i = run.frames.length - 1; i >= 0; i -= 1) {
    const frame = run.frames[i]

    if (frame === undefined) continue
    const frameType = readFrameType(frame)

    if (frameType === AGENT_TURN_PAUSED_EVENT) return 'paused'
    if (frameType === AGENT_TURN_COMPLETE_EVENT) return 'completed'
  }
  if (run.abortController.signal.aborted) return 'aborted'

  return 'completed'
}

export function recordAgentRunFinished(
  run: AgentRun,
  outcome: AgentRunMetricOutcome,
  durationMs: number,
  now: number = Date.now(),
): void {
  const attrs = runMetricAttrs(run)

  recordAgentRunPhase(run.currentPhase, now - (run.phaseStartedAt ?? run.createdAt))
  metricsRegistry().agentRunActive.add(-1, attrs)
  metricsRegistry().agentRunDuration.record(Math.max(0, durationMs) / 1000, { ...attrs, outcome })
  metricsRegistry().agentRunOutcomes.add(1, { ...attrs, outcome })
}
