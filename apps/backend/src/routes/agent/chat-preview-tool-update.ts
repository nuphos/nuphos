import { logNonStringToolError } from '@/lib/claude-code-preview/non-string-tool-error'
import { isToolSearchTitle, nuphosToolName } from '@/lib/claude-code-preview/preview-agent-update'
import {
  TOOL_PRESENTATION,
  TOOL_PRESENTATION_FRAME,
  runtimeToolResult,
  runtimeToolOutput,
} from '@/lib/claude-code-preview/preview-tool-presentation'
import { INTERRUPTED_TOOL_ERROR } from '@/lib/claude-code-preview/preview-transcript'

import type { createPreviewToolLog } from './chat-preview-tool-log'
import type { PreviewAgentUpdate } from '@/lib/claude-code-preview/preview-agent-update'
import type { PreviewToolAttribution } from '@/lib/claude-code-preview/preview-transcript'
import type { KnownTool } from '@/lib/claude-code-preview/requested-nuphos-tool'

export type PreviewToolStreamUpdate = Extract<PreviewAgentUpdate, { kind: 'tool' | 'tool-output' }>

/** How much of one command's output is streamed while it runs: a run keeps every frame. */
export const LIVE_OUTPUT_MAX = 70_000

const liveOutputLengths = new WeakMap<object, Map<string, number>>()

function emitLiveOutput(
  emit: (frame: Record<string, unknown>) => void,
  log: ReturnType<typeof createPreviewToolLog>,
  { toolCallId, delta }: Extract<PreviewAgentUpdate, { kind: 'tool-output' }>,
): void {
  const state = log.states.get(toolCallId)
  const lengths = liveOutputLengths.get(log) ?? new Map<string, number>()
  const sent = lengths.get(toolCallId) ?? 0

  if (!state || state.hidden || sent >= LIVE_OUTPUT_MAX) return
  liveOutputLengths.set(log, lengths.set(toolCallId, sent + delta.length))
  const cut = sent + delta.length >= LIVE_OUTPUT_MAX

  emit({
    type: 'tool-output-delta',
    toolCallId,
    toolName: state.toolName,
    stream: 'stdout',
    delta: cut ? `${delta.slice(0, LIVE_OUTPUT_MAX - sent)}\n[live output limit reached]\n` : delta,
  })
}

const runtimeOwners = new WeakMap<object, Set<string>>()

/** Consumes backend-only ownership declarations, never forwards them as chat parts. */
export function consumePreviewToolPresentation(
  emit: (frame: Record<string, unknown>) => void,
  log: ReturnType<typeof createPreviewToolLog>,
  frame: Record<string, unknown>,
): boolean {
  // A marked frame belongs to the runtime's own ACP call: the transcript stores that
  // call's id, so the handler's id never becomes a card a client could keep beside it.
  const marked =
    frame[TOOL_PRESENTATION] === 'runtime' &&
    ['tool-input-available', 'tool-output-available', 'tool-output-error'].includes(
      String(frame.type),
    )

  if (frame.type !== TOOL_PRESENTATION_FRAME && !marked) return false
  if ((!marked && frame.owner !== 'runtime') || typeof frame.toolName !== 'string') return true
  const names = runtimeOwners.get(log) ?? new Set<string>()

  runtimeOwners.set(log, names)
  names.add(frame.toolName)
  for (const [id, state] of log.states) {
    if (state.toolName !== frame.toolName || !state.hidden) continue
    state.hidden = false
    emit({
      type: 'tool-input-available',
      toolCallId: id,
      toolName: state.toolName,
      input: state.input ?? {},
    })
    const step = log.list().find((entry) => entry.toolCallId === id)

    if (step?.errorText !== undefined) emitToolError(emit, id, state.toolName, step.errorText)
    else if (step?.output !== undefined)
      emit({ type: 'tool-output-available', toolCallId: id, output: step.output })
  }

  return true
}

/** Emits a runtime tool's error, logging the producer if its errorText is not a string (#4920). */
function emitToolError(
  emit: (frame: Record<string, unknown>) => void,
  toolCallId: string,
  toolName: string | undefined,
  errorText: unknown,
): void {
  const frame = { type: 'tool-output-error', toolCallId, errorText }

  logNonStringToolError(frame, 'runtime', toolName)
  emit(frame)
}

/** The Nuphos tool a call runs. Once its real name is known, a title no longer changes it. */
function calledNuphosTool(
  update: Extract<PreviewAgentUpdate, { kind: 'tool' }>,
  known: KnownTool | undefined,
): string | undefined {
  const own = nuphosToolName(update.mcpToolId) ?? undefined

  if (update.toolNamed) return own

  return known?.toolNamed ? known.mcpToolName : (own ?? known?.mcpToolName)
}

export function handlePreviewToolUpdate(
  emit: (frame: Record<string, unknown>) => void,
  log: ReturnType<typeof createPreviewToolLog>,
  update: PreviewToolStreamUpdate,
): void {
  if (update.kind === 'tool-output') {
    emitLiveOutput(emit, log, update)

    return
  }
  const known = log.states.get(update.toolCallId)
  const title = oneLineTitle(update.title)
  const name = title === '' ? (known?.name ?? 'tool') : title
  const classic = calledNuphosTool(update, known)
  const toolNamed = update.toolNamed ?? known?.toolNamed
  const result = classic ? runtimeToolResult(update.rawOutput) : null

  const runtimeOwned =
    result !== null || (classic !== undefined && runtimeOwners.get(log)?.has(classic) === true)
  const displayName = classic ?? name
  const hidden =
    update.revealed || runtimeOwned
      ? false
      : (known?.hidden ?? (isToolSearchTitle(name) || classic !== undefined))
  // Undefined until the call's input arrives; a steer can cut a call off before.
  const input = update.rawInput ?? known?.input
  const revealing = known?.hidden === true && !hidden
  const parentToolUseId = update.parentToolUseId ?? known?.parentToolUseId
  const attribution: PreviewToolAttribution = {
    ...(parentToolUseId ? { parentToolUseId } : {}),
    ...(update.subagent === true || known?.subagent === true ? { subagent: true as const } : {}),
  }

  // The real name can arrive on a later update that changes nothing else.
  const identified = toolNamed !== known?.toolNamed || classic !== known?.mcpToolName

  if (!known || revealing || identified || update.rawInput !== undefined || name !== known.name) {
    log.states.set(update.toolCallId, {
      name,
      toolName: classic ?? name,
      input,
      hidden,
      ...(classic ? { mcpToolName: classic } : {}),
      ...(toolNamed ? { toolNamed } : {}),
      ...attribution,
    })
    if (!isToolSearchTitle(name)) log.record(update.toolCallId, classic ?? name, input ?? {})
    if (!hidden) {
      emit({
        type: 'tool-input-available',
        toolCallId: update.toolCallId,
        toolName: displayName,
        input: input ?? {},
        ...attribution,
      })
    }
  }
  // A runtime can stamp the spawning call on a later update than the one that
  // recorded the step, so attribution is merged even when the fields above are
  // unchanged.
  if (update.parentToolUseId || update.subagent) log.attribute(update.toolCallId, attribution)
  if (update.status === 'completed') {
    const output = result
      ? runtimeToolOutput(result)
      : (update.rawOutput ?? update.contentText ?? null)

    if (result?.isError === true) {
      const errorText = log.fail(
        update.toolCallId,
        typeof output === 'string' ? output : JSON.stringify(output),
      )

      if (!hidden) emitToolError(emit, update.toolCallId, displayName, errorText)

      return
    }

    log.complete(update.toolCallId, output)
    if (!hidden) emit({ type: 'tool-output-available', toolCallId: update.toolCallId, output })
  } else if (update.status === 'failed') {
    const errorText =
      update.contentText ??
      (typeof update.rawOutput === 'string' ? update.rawOutput : `${name} failed`)

    const cause = log.fail(update.toolCallId, errorText)

    if (!hidden) emitToolError(emit, update.toolCallId, displayName, cause)
  }
}

/** Calls still waiting on a result: the ones a steer arriving now could cut off. */
export function openToolCalls(log: ReturnType<typeof createPreviewToolLog>): string[] {
  return log
    .list()
    .filter((step) => step.output === undefined && step.errorText === undefined)
    .map((step) => step.toolCallId)
}

/**
 * A steer aborts the running cycle. A call it cut off while the model was
 * still writing its input never runs, so no result ever arrives and its timer
 * would tick until the turn ends. Once the agent answers the steer, close the
 * calls that were open at the steer and never got their input. A call with
 * input may be a background command that is still running, so it stays open.
 */
export function closeCallsCutOffBySteer(
  emit: (frame: Record<string, unknown>) => void,
  log: ReturnType<typeof createPreviewToolLog>,
  cutOff: readonly string[],
): void {
  const open = new Set(openToolCalls(log))

  for (const toolCallId of cutOff) {
    const state = log.states.get(toolCallId)

    if (!open.has(toolCallId) || state?.input !== undefined) continue
    const errorText = log.fail(toolCallId, INTERRUPTED_TOOL_ERROR)

    if (!state?.hidden) emitToolError(emit, toolCallId, state?.toolName, errorText)
  }
}

/** Calls open when the latest steer arrived, closed by the agent's next output. */
export function trackSteerCutOff(
  emit: (frame: Record<string, unknown>) => void,
  log: ReturnType<typeof createPreviewToolLog>,
) {
  let cutOff: string[] = []

  return {
    /** No update: streamed text. An update for a call open at the steer is not an answer. */
    observe(update?: PreviewAgentUpdate) {
      if (update?.kind === 'steering') {
        cutOff = openToolCalls(log)

        return
      }
      if (cutOff.length === 0) return
      const call = update?.kind === 'tool' || update?.kind === 'tool-output'

      if (call && cutOff.includes(update.toolCallId)) return
      closeCallsCutOffBySteer(emit, log, cutOff)
      cutOff = []
    },
  }
}

const TITLE_MAX = 120

/**
 * A call's title as one short line. Codex titles a shell call with its whole
 * command, which the call's input already carries, so every stored and
 * streamed command went out twice.
 */
export function oneLineTitle(title: string): string {
  const line = title.trimStart().split('\n', 1)[0] ?? ''

  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line
}
