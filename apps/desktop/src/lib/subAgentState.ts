import { attentionInputRequests } from './agentInputRequests.ts'
import { chatRowIndicator } from './runtimeExecution.ts'

import type { RuntimeExecution } from './runtimeExecution.ts'
import type { AgentConversation } from '../api/agent-types.ts'

/** Where a sub-agent stands: asking the user, working, or finished. */
export type SubAgentState = 'waiting' | 'running' | 'done'

/** Whether a turn holds a tool call until someone approves or denies it. */
export function awaitsToolApproval(runtimeState: RuntimeExecution | undefined): boolean {
  return (runtimeState?.requests ?? []).some((request) => request.kind === 'agent-permission')
}

/**
 * An open question or tool approval outranks a running turn or background
 * work; a thread doing neither is done, a stopped or disconnected runtime
 * included.
 */
export function subAgentState(
  conversation: Pick<AgentConversation, 'inputRequests' | 'botOnboarding'>,
  runtimeState: RuntimeExecution | undefined,
): SubAgentState {
  if (attentionInputRequests(conversation).length > 0 || awaitsToolApproval(runtimeState))
    return 'waiting'
  const indicator = chatRowIndicator(runtimeState, false)

  return indicator === 'turn' || indicator === 'background' ? 'running' : 'done'
}

/** Why a row carries its dot, if it does. */
export type RowDot = 'unread' | 'waiting' | null

/**
 * A top level chat's dot is its unread reply. A thread talks through its
 * parent, so its unread state means nothing: only an open question or tool
 * approval, which the parent cannot resolve on its own, gives it a dot.
 */
export function rowDot(
  conversation: Pick<AgentConversation, 'parentSessionId' | 'inputRequests' | 'botOnboarding'>,
  runtimeState: RuntimeExecution | undefined,
  unread: boolean,
): RowDot {
  if (!conversation.parentSessionId) return unread ? 'unread' : null

  return subAgentState(conversation, runtimeState) === 'waiting' ? 'waiting' : null
}

/**
 * A sidebar row's gutter dot: its own, or else the first among the rows it
 * folds away. Only conversation and project rows keep a gutter (undefined).
 */
export function gutterDot(
  row: { key: string; project?: unknown; dot?: RowDot },
  folded: { dot?: RowDot }[],
): RowDot | undefined {
  if (!row.key.startsWith('agent-session:') && !row.project) return undefined

  return row.dot ?? folded.find((kid) => kid.dot)?.dot ?? null
}
