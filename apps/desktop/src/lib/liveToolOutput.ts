import { useSyncExternalStore } from 'react'

import { nextLiveToolOutput } from '../components/agent/panel/toolOutputDelta.ts'

import type { RuntimeExecution } from './runtimeExecution.ts'

export type LiveToolOutput = { stdout: string; stderr: string }

// Ephemeral per-session live terminal output fed by `tool-output-delta` SSE frames.
// Never persisted: entries are cleared as soon as the tool finishes or exits.
let snapshot: ReadonlyMap<string, ReadonlyMap<string, LiveToolOutput>> = new Map()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function parseDeltaStream(stream: unknown): 'stdout' | 'stderr' | null {
  if (stream === 'stdout' || stream === 'stderr') return stream

  return null
}

export function applyLiveToolOutputDelta(
  sessionId: string | null | undefined,
  event: Record<string, unknown>,
): void {
  const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : ''
  const stream = parseDeltaStream(event.stream)
  const delta = typeof event.delta === 'string' ? event.delta : ''

  if (!sessionId || !toolCallId || !stream || !delta) return

  const replace = event.replace === true
  const prevSession = snapshot.get(sessionId)
  const prevTool = prevSession?.get(toolCallId) ?? { stdout: '', stderr: '' }
  const nextTool: LiveToolOutput = {
    ...prevTool,
    [stream]: nextLiveToolOutput(prevTool[stream], delta, replace),
  }

  if (prevTool.stdout === nextTool.stdout && prevTool.stderr === nextTool.stderr) return

  const nextSession = new Map(prevSession)

  nextSession.set(toolCallId, nextTool)
  const next = new Map(snapshot)

  next.set(sessionId, nextSession)
  snapshot = next
  emit()
}

export function clearLiveToolOutput(
  sessionId: string | null | undefined,
  toolCallId?: string,
): void {
  if (!sessionId) return
  const prevSession = snapshot.get(sessionId)

  if (!prevSession) return
  if (toolCallId === undefined) {
    const next = new Map(snapshot)

    next.delete(sessionId)
    snapshot = next
    emit()

    return
  }
  if (!prevSession.has(toolCallId)) return
  const nextSession = new Map(prevSession)

  nextSession.delete(toolCallId)
  const next = new Map(snapshot)

  if (nextSession.size === 0) next.delete(sessionId)
  else next.set(sessionId, nextSession)
  snapshot = next
  emit()
}

export function pruneLiveToolOutputForState(sessionId: string, state: RuntimeExecution): void {
  const prevSession = snapshot.get(sessionId)

  if (!prevSession) return
  const hasRunningTerminal = (state.tools ?? []).some((tool) => tool.terminal?.status === 'running')

  if (state.state === 'idle' && !hasRunningTerminal) {
    clearLiveToolOutput(sessionId)

    return
  }
  const exitedIds = (state.tools ?? [])
    .filter((tool) => tool.terminal?.status === 'exited' && prevSession.has(tool.id))
    .map((tool) => tool.id)

  if (exitedIds.length === 0) return
  const nextSession = new Map(prevSession)

  for (const id of exitedIds) nextSession.delete(id)
  const next = new Map(snapshot)

  if (nextSession.size === 0) next.delete(sessionId)
  else next.set(sessionId, nextSession)
  snapshot = next
  emit()
}

export function subscribeLiveToolOutputs(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function getLiveToolOutputs(): ReadonlyMap<string, ReadonlyMap<string, LiveToolOutput>> {
  return snapshot
}

export function useLiveToolOutputs(): ReadonlyMap<string, ReadonlyMap<string, LiveToolOutput>> {
  return useSyncExternalStore(subscribeLiveToolOutputs, getLiveToolOutputs, getLiveToolOutputs)
}
