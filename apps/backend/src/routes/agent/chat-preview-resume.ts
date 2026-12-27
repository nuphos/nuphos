// POST /agent/chat arriving while a Claude Code turn is parked on a human
// decision: the body IS the decision (the desktop stamps approval/tool output
// onto the tool part, or the user simply answered), so resolve the wait and
// hand the new streamId to the run's replica instead of starting a turn.
import { markAgentRunAdopting } from '@/lib/agent/run-store'
import {
  listPendingPreviewWaits,
  resolvePreviewDecision,
} from '@/lib/claude-code-preview/decision-waiter'
import { redisEnabled } from '@/lib/redis'

import type { AgentChatBody, AgentRun } from './types'
import type { PreviewWait } from '@/lib/claude-code-preview/decision-waiter'
import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'
import type { UIMessage } from 'ai'

type ToolPartLike = {
  type: string
  toolCallId?: string
  toolName?: string
  state?: string
  output?: unknown
  approval?: { id?: string; approved?: boolean; [key: string]: unknown }
}

function isToolPart(candidate: ToolPartLike): boolean {
  // AI SDK UI messages serialize statically named tools as `tool-<name>` and
  // dynamic tools as `dynamic-tool`. Keep accepting the legacy normalized
  // `tool` shape too, since persisted/older clients may still send it.
  return (
    candidate.type === 'tool' ||
    candidate.type === 'dynamic-tool' ||
    candidate.type.startsWith('tool-')
  )
}

function toolPartFor(messages: UIMessage[], wait: PreviewWait): ToolPartLike | undefined {
  const toolCallId = wait.kind === 'agent-permission' ? wait.ref : wait.waitId

  if (!toolCallId) return undefined
  for (let index = messages.length - 1; index >= 0; index--) {
    const part = (messages[index]?.parts as ToolPartLike[] | undefined)?.find((candidate) => {
      if (!isToolPart(candidate) || candidate.toolCallId !== toolCallId) return false

      return wait.kind !== 'agent-permission' || candidate.approval?.id === `openab:${wait.waitId}`
    })

    if (part) return part
  }

  return undefined
}

function lastUserText(messages: UIMessage[]): string {
  const last = [...messages].reverse().find((message) => message.role === 'user')

  return (
    last?.parts
      .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
      .map((part) => part.text)
      .join('\n') ?? ''
  )
}

function decisionPayload(
  body: AgentChatBody,
  part: ToolPartLike | undefined,
  fromAgent: boolean,
): Record<string, unknown> {
  // An approval is its person's say-so: one a task or agent token sends approves nothing.
  const approved = fromAgent ? undefined : part?.approval?.approved
  const decided = approved === undefined ? undefined : approved ? 'approved' : 'rejected'

  return {
    ...(body.resumeReason ? { resumeReason: body.resumeReason } : {}),
    ...(decided ? { decision: decided } : {}),
    ...(part?.output === undefined ? {} : { output: part.output }),
    ...(part ? {} : { userMessage: lastUserText(body.messages) }),
  }
}

/**
 * Resolves the wait this request answers, if any. Prefers the wait whose
 * tool card the body carries a response for; otherwise the newest wait
 * (REST-decided approvals arrive here only as a continuation).
 */
export async function resolvePreviewWaitFromChat(args: {
  userId: string
  sessionId: string
  streamId: string
  body: AgentChatBody
  /** The runtime's snapshot lists every undecided wait; with none, there is nothing to answer. */
  snapshot?: SessionExecutionState
  /** Sent by a task or agent token rather than its person. */
  fromAgent?: boolean
}): Promise<PreviewWait | null> {
  if (args.snapshot?.schemaVersion === 2 && !args.snapshot.requests?.length) return null
  const pending = await listPendingPreviewWaits(args.userId, args.sessionId)

  if (pending.length === 0) return null
  const answered = pending.find((wait) => toolPartFor(args.body.messages, wait))
  const wait = answered ?? pending[pending.length - 1]

  if (!wait) return null
  const resolved = await resolvePreviewDecision({
    userId: args.userId,
    sessionId: args.sessionId,
    waitId: wait.waitId,
    payload: decisionPayload(
      args.body,
      toolPartFor(args.body.messages, wait),
      args.fromAgent === true,
    ),
    streamId: args.streamId,
  })

  return resolved ? wait : null
}

const LOCAL_ADOPT_WAIT_REDIS_MS = 1_000

/** The continuation run, once the turn's replica has adopted the streamId. */
export async function awaitAdoptedPreviewRun(
  userId: string,
  streamId: string,
  timeoutMs = 5_000,
): Promise<AgentRun | null> {
  // Lazy: the run registry sits in the routes/agent import cycle, which only
  // resolves when entered from the route module.
  const { agentRunKey, agentRuns } = await import('./run-registry')
  const key = agentRunKey(userId, streamId)
  // With Redis enabled, cap the local wait well below the client's 5s
  // first-byte timeout: an owning replica (500ms poll) still serves its stream
  // locally without Redis frame truncation, while non-owner replicas or slow
  // tunnels hand off to resumeFromRedisOrThrow before headers stall.
  const waitMs = redisEnabled() ? Math.min(timeoutMs, LOCAL_ADOPT_WAIT_REDIS_MS) : timeoutMs
  const deadline = Date.now() + waitMs

  for (;;) {
    const run = agentRuns.get(key)

    if (run) return run
    if (Date.now() >= deadline) {
      if (redisEnabled()) await markAgentRunAdopting(userId, streamId)

      return null
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
