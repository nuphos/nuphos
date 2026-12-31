import { logEvent } from '@/lib/observability'

import { lastTextChunkTracker } from './codex-turn-settle'
import { isAdapterWarning } from './openab-acp-timers'
import { previewTextMetadata } from './preview-text-metadata'
import { redactStreamedUpdates, sessionTerminalRedactor } from './streamed-token-redaction'

import type {
  PreviewAgentUpdate,
  PreviewTextMetadata,
  ShownAgentUpdate,
} from './preview-agent-update'
import type { TurnTiming } from './turn-timing'

type PromptTarget = { conversationId: string; provider: string; runtimeId?: string }

/** The shim's turn timing as log fields; absent ones stay out. */
function timingFields(timing: TurnTiming | undefined) {
  if (!timing) return {}
  const fields = {
    model: timing.model,
    first_event_kind: timing.firstEventKind,
    prompt_to_first_event_ms: timing.promptToFirstEventMs,
    prompt_to_first_tool_call_ms: timing.promptToFirstToolCallMs,
    prompt_to_first_tool_running_ms: timing.promptToFirstToolRunningMs,
    prompt_to_first_tool_result_ms: timing.promptToFirstToolResultMs,
    turn_ms: timing.turnMs,
    retries: timing.retries,
    retry_message: timing.retryMessage,
    error_name: timing.error?.name,
    error_message: timing.error?.message,
    error_status_code: timing.error?.statusCode,
  }

  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

/** Updates that report on the runtime, not something the turn said or ran. */
const BOOKKEEPING = new Set<PreviewAgentUpdate['kind']>([
  'runtime-state',
  'turn-timing',
  'turn-usage',
])

/** Keep the prompt's text metadata attached after streaming token redaction. */
export function redactedPromptUpdates(
  onText: (text: string, metadata?: PreviewTextMetadata) => void,
  onAgent?: (update: ShownAgentUpdate) => void,
  target?: PromptTarget,
  sealed = false,
  session?: object,
) {
  // How long the model takes to start answering, per agent (#4859).
  // A runtime that measures the turn itself (the OpenCode shim) says which
  // model answered, how often it retried, and where the time went (#7029).
  const sentAt = Date.now()
  let firstOutputMs: number | undefined
  let timing: TurnTiming | undefined
  const firstOutput = () => {
    if (firstOutputMs !== undefined || !target) return
    firstOutputMs = Date.now() - sentAt
    logEvent('info', 'agent.chat.first_output', {
      session_id: target.conversationId,
      provider: target.provider,
      runtime_id: target.runtimeId,
      first_output_ms: firstOutputMs,
      ...timingFields(timing),
    })
  }
  const turnTiming = (next: TurnTiming) => {
    timing = next
    if (next.phase !== 'end' || !target) return
    logEvent('info', 'agent.chat.turn_timing', {
      session_id: target.conversationId,
      provider: target.provider,
      runtime_id: target.runtimeId,
      ...(firstOutputMs !== undefined ? { first_output_ms: firstOutputMs } : {}),
      ...timingFields(next),
    })
  }
  const text = lastTextChunkTracker(onText)
  const live = redactStreamedUpdates(
    (update) => {
      if (update.kind === 'text') text.onTextDelta(update.text, previewTextMetadata(update))
      else if (update.kind === 'agent' && update.update.kind !== 'turn-timing')
        onAgent?.(update.update)
    },
    () => sealed,
    () => !sealed,
    session ? sessionTerminalRedactor(session) : undefined,
  )

  let acted = false

  return {
    last: text.last,
    /** Whether the turn has said or run anything yet. */
    acted: () => acted,
    flush: live.flush,
    onTextDelta: (delta: string, metadata?: PreviewTextMetadata) => {
      if (!isAdapterWarning(delta, metadata?.messageId)) {
        acted = true
        firstOutput()
      }
      live.deliver({ kind: 'text', text: delta, ...metadata })
    },
    onAgentUpdate: (update: PreviewAgentUpdate) => {
      if (!BOOKKEEPING.has(update.kind)) acted = true
      if (update.kind === 'turn-timing') return turnTiming(update.timing)
      if (update.kind === 'thought' || update.kind === 'tool') firstOutput()
      live.deliver({ kind: 'agent', update })
    },
  }
}
