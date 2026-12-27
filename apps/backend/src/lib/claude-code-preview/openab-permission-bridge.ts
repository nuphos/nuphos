import { getSessionBypass } from '@/lib/agent/auto-mode/store'
import { hasWaitingMessageFrom } from '@/lib/agent/pending-queue'
import { clearAgentRunAdopting } from '@/lib/agent/run-store'
import { logEvent } from '@/lib/observability'
import { capture } from '@/lib/posthog'

import {
  awaitPreviewDecision,
  registerPreviewWait,
  supersedePendingAgentPermissions,
} from './decision-waiter'
import { allowOnce, cancelled, deniedOutcome, optionById } from './openab-permission-options'
import { askableInOwnerBotChat } from './owner-bot-chat'
import { nuphosAsksFirst } from './tool-approval'
import { allowedUnattended, unattendedDeniedText, unattendedTurn } from './unattended-permission'

import { previewToolCall } from './decision-waiter'

import type { PreviewDecision, PreviewToolCall, PreviewWait } from './decision-waiter'
import type { OpenAbPermissionOutcome, OpenAbPermissionRequest } from './openab-acp-session'
import type { PreviewAgentUpdate } from './preview-agent-update'
import type { KnownTool } from './requested-nuphos-tool'
import type { UnattendedRun } from './unattended-permission'

// OpenAB's ACP gateway currently gives a prompt roughly three minutes to
// finish. Keep the human decision inside that envelope so a missed approval
// fails closed and returns control to the model instead of surfacing the
// misleading "Timed out waiting for agent backend" transport error first.
export const OPENAB_PERMISSION_DECISION_TIMEOUT_MS = 2 * 60_000
export const PERMISSION_TIMED_OUT_TEXT = 'Permission request timed out'
const PERMISSION_CANCELLED_TEXT = 'Permission request was cancelled'
const PERMISSION_SUPERSEDED_TEXT =
  'Not run: a new message cancelled the pending approval. Ask again if you still want it.'

type PermissionBridgeDeps = {
  getSessionBypass: (conversationId: string, userId: string) => Promise<boolean>
  registerWait: (args: {
    userId: string
    sessionId: string
    waitId?: string
    kind: 'agent-permission'
    ref: string
    toolCall: PreviewToolCall
  }) => Promise<PreviewWait>
  awaitDecision: (args: {
    userId: string
    sessionId: string
    waitId: string
    timeoutMs: number
    signal?: AbortSignal
  }) => Promise<
    { timedOut: true; reason?: string } | { timedOut: false; decision: PreviewDecision }
  >
  hasPendingMessages?: (userId: string, sessionId: string, actorUserId: string) => Promise<boolean>
  supersedePermissions?: (args: {
    userId: string
    sessionId: string
    supersededByUserId?: string
  }) => Promise<number>
  /** Whether a woken turn's channel is its owner's own Bot chat, where the owner can be asked. */
  inOwnerBotChat?: (args: {
    channelIds: readonly string[]
    agentSessionId: string
    ownerUserId: string
  }) => Promise<boolean>
}

const defaultDeps: PermissionBridgeDeps = {
  getSessionBypass,
  registerWait: registerPreviewWait,
  awaitDecision: awaitPreviewDecision,
  hasPendingMessages: hasWaitingMessageFrom,
  supersedePermissions: supersedePendingAgentPermissions,
}

export async function handleOpenAbPermissionRequest(
  args: {
    userId: string
    conversationOwnerUserId?: string
    conversationId: string
    request: OpenAbPermissionRequest
    /** What the call itself already said: codex-acp asks about an MCP call by its id alone. */
    knownTool?: KnownTool
    emit: (frame: Record<string, unknown>) => void
    handleTool: (update: Extract<PreviewAgentUpdate, { kind: 'tool' }>) => void
    /** Stops waiting when the turn is stopped; the agent is then answered with a cancel. */
    signal?: AbortSignal
    /** Called with the decision before the agent is answered, so the continuation lands on the decider's stream. */
    onDecision?: (decision: PreviewDecision) => void
    /** Runs before anything is asked: the turn's own send leaves the queue, so it cannot supersede its approval. */
    beforeAsk?: () => Promise<unknown>
    /** The turn's run: a headless one has nobody in the app to approve its requests. */
    run?: UnattendedRun
  },
  deps: PermissionBridgeDeps = defaultDeps,
): Promise<OpenAbPermissionOutcome> {
  const { request } = args
  const unattended = unattendedTurn(args.run)

  await args.beforeAsk?.()
  if (args.signal?.aborted) return cancelled()
  const toolCallId = request.toolCall.toolCallId

  if (!toolCallId || request.options.length === 0) {
    logEvent('warn', 'agent.openab_permission.cancelled', {
      reason: toolCallId ? 'no_options' : 'missing_tool_call_id',
      conversation_id: args.conversationId,
    })

    return cancelled()
  }
  const bypass = await deps.getSessionBypass(
    args.conversationId,
    args.conversationOwnerUserId ?? args.userId,
  )
  const nuphosAsks = !bypass && nuphosAsksFirst(request, args.knownTool)

  // Nuphos MCP tool cards are normally hidden (the handler renders its own);
  // an approval request has nowhere to attach unless this card is visible.
  // Full Access, or a host tool Nuphos asks about itself, would show such a call twice.
  args.handleTool({
    kind: 'tool',
    toolCallId,
    title: request.toolCall.title,
    status: 'pending',
    ...(bypass || nuphosAsks ? {} : { revealed: true }),
    ...(request.toolCall.rawInput === undefined ? {} : { rawInput: request.toolCall.rawInput }),
  })

  const allow = (layer: string, reason: string): OpenAbPermissionOutcome => {
    const allowed = allowOnce(request.options)

    // Logged so a lost answer can be told apart from a request that never arrived.
    logEvent('info', 'agent.openab_permission.bypassed', {
      conversation_id: args.conversationId,
      tool_call_id: toolCallId,
      allowed: Boolean(allowed),
      layer,
    })

    args.emit({
      type: 'authorization-decision',
      toolCallId,
      decision: allowed ? 'allow' : 'deny',
      layer,
      reason: allowed ? reason : 'The agent did not offer an allow option.',
    })

    return allowed ? { outcome: { outcome: 'selected', optionId: allowed.optionId } } : cancelled()
  }

  if (bypass) return allow('bypass', 'Full Access is enabled for this conversation.')
  if (nuphosAsks) return allow('nuphos', 'Nuphos asks before this tool runs.')
  if (
    unattended.headless &&
    allowedUnattended(request.toolCall, unattended.wokenChannelIds, args.knownTool)
  )
    return allow('unattended', 'An automatic turn may read, and reply where it was called.')

  const settleDenied = (
    errorText: string,
    answer: 'cancel' | 'reject' = 'cancel',
  ): OpenAbPermissionOutcome => {
    args.handleTool({
      kind: 'tool',
      toolCallId,
      title: request.toolCall.title,
      status: 'failed',
      contentText: errorText,
      revealed: true,
    })
    logEvent('info', 'agent.openab_permission.denied', {
      conversation_id: args.conversationId,
      tool_call_id: toolCallId,
      reason: errorText,
    })

    return deniedOutcome(request.options, answer)
  }

  // Nobody is there to answer, so asking would only time out; a reject lets the turn reply.
  // The owner's own Bot chat, and a sub-Task's sidebar, still ask.
  if (unattended.failFast && !(await askableInOwnerBotChat(args, deps.inOwnerBotChat)))
    return settleDenied(unattendedDeniedText(request.toolCall), 'reject')

  const wait = await deps.registerWait({
    userId: args.userId,
    sessionId: args.conversationId,
    kind: 'agent-permission',
    ref: toolCallId,
    toolCall: previewToolCall(request.toolCall.title, request.toolCall.rawInput),
  })

  // Close both sides of the enqueue/register race. If the message arrived
  // first, this check resolves the wait we just registered. If the wait was
  // already visible first, the Slack enqueue path resolves it. In neither
  // ordering can an acknowledged message sit behind an approval timeout.
  const conversationOwnerUserId = args.conversationOwnerUserId ?? args.userId
  const hasPendingMessages = deps.hasPendingMessages ?? defaultDeps.hasPendingMessages!
  const supersedePermissions = deps.supersedePermissions ?? defaultDeps.supersedePermissions!

  // Only the person whose turn this is supersedes it; an agent's message waits its turn.
  if (await hasPendingMessages(conversationOwnerUserId, args.conversationId, args.userId)) {
    const superseded = await supersedePermissions({
      userId: args.userId,
      sessionId: args.conversationId,
    })

    const properties = {
      session_id: args.conversationId,
      conversation_owner_user_id: conversationOwnerUserId,
      active_actor_user_id: args.userId,
      tool_call_id: toolCallId,
      superseded_count: superseded,
      source: 'openab_permission_bridge',
      race_order: 'message_before_permission',
    }

    logEvent('info', 'agent.permission.superseded_by_user_message', properties)
    capture('agent_permission_superseded_by_user_message', {
      distinctId: args.userId,
      properties,
    })

    return settleDenied(PERMISSION_SUPERSEDED_TEXT)
  }

  args.emit({
    type: 'authorization-decision',
    toolCallId,
    decision: 'require_auth',
    layer: 'openab_acp',
  })
  args.emit({
    type: 'tool-approval-request',
    toolCallId,
    approvalId: `openab:${wait.waitId}`,
    source: 'openab',
    options: request.options,
  })

  const resolved = await deps.awaitDecision({
    userId: args.userId,
    sessionId: args.conversationId,
    waitId: wait.waitId,
    timeoutMs: OPENAB_PERMISSION_DECISION_TIMEOUT_MS,
    ...(args.signal ? { signal: args.signal } : {}),
  })

  if (resolved.timedOut || args.signal?.aborted) {
    // A headless turn nobody answered goes on and says it was not run.
    return resolved.timedOut && resolved.reason === 'timeout'
      ? settleDenied(PERMISSION_TIMED_OUT_TEXT, unattended.refusal)
      : settleDenied(PERMISSION_CANCELLED_TEXT)
  }
  if (args.onDecision) args.onDecision(resolved.decision)
  else if (resolved.decision.streamId) {
    // eslint-disable-next-line @typescript-eslint/no-floating-promises
    clearAgentRunAdopting(conversationOwnerUserId, resolved.decision.streamId)
  }
  const { payload } = resolved.decision

  if (payload.decision !== 'approved') {
    if (payload.reason === 'superseded_by_user_message')
      return settleDenied(PERMISSION_SUPERSEDED_TEXT)

    // A person's deny carries no reason; abandoned waits (runtime Stop, supersede,
    // OpenAB's own cancel) always do.
    return payload.reason === undefined
      ? settleDenied('Permission denied', unattended.refusal)
      : settleDenied(PERMISSION_CANCELLED_TEXT)
  }
  const selected =
    payload.selectedOptionId === undefined
      ? allowOnce(request.options)
      : optionById(request.options, payload.selectedOptionId)

  return selected
    ? { outcome: { outcome: 'selected', optionId: selected.optionId } }
    : settleDenied('Permission denied')
}
