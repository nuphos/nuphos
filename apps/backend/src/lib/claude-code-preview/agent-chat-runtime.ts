import { getConversationPreviewAttachment, isTurnRevoked } from '@/lib/agent/db'
import { reportRefusedSignIn } from '@/lib/agent/devices/agent-registry-store'
import { sameRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { instructionsUpdate } from '@/lib/instructions/prompt'

import { registry } from './agent-chat-registry'
import {
  setClaudeCodeAutonomousPermissionHandler,
  setClaudeCodeAutonomousUpdateHandler,
} from './autonomous-session-observer'
import { backgroundWorkPrompt, noteLostInnerSession } from './background-work'
import { e2eTurn } from './e2e-turn'
import { openConversationSession } from './open-conversation-session'
import { pendingTurnSettings } from './own-session-config'
import { codexAccountLookupFailed } from './plain-failure'
import { promptFailure } from './prompt-failure'
import { redactedPromptUpdates } from './redacted-prompt-updates'
import { promptLead, resendWhenReplaced } from './replaced-session-resend'
import { retractedPrompt } from './retracted-notice'
import { materializeRuntimeAttachments } from './runtime-attachments'
import { noteTurnSignIn } from './runtime-auth-refusal'
import { assertConversationRuntimeAvailable } from './runtime-portability-store'
import { refusal } from './runtime-refusal'
import { settledTurn, startedTurn } from './session-config-record'
import {
  previewSessionPrincipalChanged,
  sessionContextStale,
  turnDefaults,
} from './session-context'
import { pushSessionCredentials } from './session-credential-push'
import { probeExecutionState } from './session-execution-state'
import { observeSession, resumeSessionOn } from './session-reattach'
import {
  MAX_PREVIEW_CONVERSATION_ID_LENGTH,
  cancelActiveTeamTurn,
  RUNTIME_CWD,
} from './team-openab-runtime'
import { renewTurnCredentials } from './turn-credential-renewal'
import { cancels, lostBeforePrompt, probeFailure } from './turn-diagnostics'

import type { PromptTurnArgs } from './prompt-turn-args'

export {
  previewRuntimeObservability,
  cancelPreviewConversationSession,
} from './agent-chat-registry'

export { openConversationSession } from './open-conversation-session'
export { setClaudeCodeAutonomousUpdateHandler, setClaudeCodeAutonomousPermissionHandler }
export type {
  ClaudeCodeAutonomousContext,
  ClaudeCodeAutonomousPermission,
  ClaudeCodeAutonomousUpdate,
} from './autonomous-session-observer'
export { resolveConversationChatRuntime } from './conversation-chat-route'
export type { ConversationChatRuntime } from './conversation-chat-route'

export {
  SESSION_CONTEXT_REFRESH_MS,
  previewSessionPrincipalChanged,
  sessionContextStale,
} from './session-context'

/**
 * Runs one prompt on the conversation's OpenAB session, streaming text deltas.
 * Reuses the shared Team connection, reattaches with `session/load` after a transport loss, and
 * keeps one active turn per conversation. `unsent`: stopped before the agent received the prompt.
 * How it ends also notes whether the agent's provider refused its sign-in (runtime-auth-refusal).
 */
export const runClaudeCodePreviewPrompt = (args: Omit<PromptTurnArgs, 'onPromptSend'>) => {
  let promptSent = false
  const onPromptSend = () => {
    promptSent = true
  }
  const turn = promptTurn({ ...args, onPromptSend }).catch(async (error: unknown) => {
    // A failed account lookup is queued to run again, which a turn stopped or revoked must not be.
    if (codexAccountLookupFailed(error)) {
      const revoked = await isTurnRevoked(args.conversationId, args.turnKey).catch(() => false)
      // A Stop can land during that read, so its flag is read after it.

      if (revoked || cancels(args.signal))
        return { stopReason: 'cancelled', ...(promptSent ? {} : { unsent: true as const }) }
    }
    // Once sent, the runtime may be running it: sending it again could run it twice.
    if (promptSent || cancels(args.signal)) throw error
    // Losing computer access fails preparation in whatever way comes first: that is a stop.
    // A failed read leaves the failure as it was, so a queued message is still sent again.
    if (await isTurnRevoked(args.conversationId, args.turnKey).catch(() => false))
      return { stopReason: 'cancelled', unsent: true as const }
    throw lostBeforePrompt(error)
  })

  return noteTurnSignIn(args.teamId, args.endpoint.runtimeId, turn, reportRefusedSignIn)
}

async function promptTurn(args: PromptTurnArgs): Promise<{ stopReason: string; unsent?: true }> {
  if (args.conversationId.length > MAX_PREVIEW_CONVERSATION_ID_LENGTH) {
    throw new Error('Conversation id is invalid.')
  }
  await assertConversationRuntimeAvailable(args.conversationId)
  const currentAttachment = await getConversationPreviewAttachment(args.conversationId, args.teamId)

  if (currentAttachment && !sameRuntimeUrl(currentAttachment.runtimeUrl, args.endpoint.url))
    throw new Error('Conversation runtime changed. Retry this message.')
  let fresh = false
  const open = () =>
    openConversationSession(
      args.teamId,
      args.conversationId,
      args.userId,
      args.locale,
      args.endpoint,
      args.mcpServers ?? [],
      args.systemPrompt,
      args.runtime,
      () => {
        fresh = true
      },
      args.conversationOwnerUserId ?? args.userId,
    )
  // Ask admission before resuming the session here: its output goes to the last replica
  // to resume it, so a refused message must not take a running turn away (#4540).
  const observe = () =>
    probeExecutionState({
      teamId: args.teamId,
      sessionId: args.conversationId,
      userId: args.conversationOwnerUserId ?? args.userId,
      agentRuntime: args.endpoint.provider ?? 'claude-code',
      runtimeId: args.endpoint.runtimeId,
      claudeCodePreview: { runtimeUrl: args.endpoint.url, openabSessionId },
    }).catch(async (cause: unknown) => {
      throw await probeFailure(cause, args.conversationId, args.endpoint)
    })
  const openabSessionId = currentAttachment?.openabSessionId ?? (await open()).openabSessionId
  const observed = await observe()

  if (observed.schemaVersion === 2 && observed.phase === 'resume_disconnected') {
    await resumeSessionOn(await open(), await registry.acquire(args.teamId, args.endpoint))
    const reattached = await observe()

    // Still parked: the next prompt would only land here again. Fail this one.
    if (reattached.schemaVersion === 2 && reattached.phase === 'resume_disconnected')
      throw new Error('The agent could not be reattached to its background work. Try again later.')
    // The same refusal admission gives a busy runtime: the client keeps the
    // message queued and sends it once the continuation finishes.
    throw refusal(
      'Reconnected to the agent; it is continuing after a background task. Send again once it finishes.',
    )
  }
  if (observed.schemaVersion !== 2)
    throw new Error(
      typeof observed.label === 'string' ? observed.label : 'Agent is not accepting messages',
    )
  if (!observed.actions?.send)
    throw refusal(observed.label ?? 'The agent cannot accept a message yet')

  const session = await open()
  // A lost session found while opening may have moved the stored settings back to the pick.
  const attachment =
    fresh && currentAttachment
      ? await getConversationPreviewAttachment(args.conversationId, args.teamId)
      : currentAttachment
  const principalChanged = previewSessionPrincipalChanged(session, args.userId, args.runtime)

  const nextContext = {
    mcpServers: args.mcpServers ?? session.mcpServers,
    systemPrompt: args.systemPrompt ?? (principalChanged ? undefined : session.systemPrompt),
    runtime: {
      ...(args.runtime || principalChanged ? args.runtime : session.runtime),
      defaults: turnDefaults(session, attachment),
      // Fixed when the session opened; a turn's own runtime context never carries it.
      workingDirectory: session.runtime?.workingDirectory,
    },
    userId: args.userId,
    conversationOwnerUserId: args.conversationOwnerUserId ?? args.userId,
    locale: args.locale,
  }
  const activeTurn = startedTurn(cancels(args.signal), args.text, args.userId)
  const onAbort = () => {
    if (!cancels(args.signal)) return
    activeTurn.cancelled = true
    if (session.activeTurn === activeTurn) cancelActiveTeamTurn(session)
  }

  let renewal: ReturnType<typeof renewTurnCredentials> | undefined

  args.signal.addEventListener('abort', onAbort, { once: true })
  try {
    // Later turns stay on the runtime the conversation was placed on, even if
    // the team's resolved runtime set has changed since.
    const client = await registry.acquire(session.teamId, session.endpoint)

    activeTurn.client = client
    if (activeTurn.cancelled) return { stopReason: 'cancelled', unsent: true }
    Object.assign(nextContext.runtime, await pendingTurnSettings(client, session, attachment))
    if (activeTurn.cancelled) return { stopReason: 'cancelled', unsent: true }
    // MCP tokens, runtime environment, and the personal portion of the system
    // prompt are execution-principal scoped. A shared Slack conversation can
    // legitimately switch actors between serialized turns; re-load even on
    // the same transport so the next actor never inherits the previous one's
    // credentials or personal context.
    const rebind = session.client !== client || principalChanged

    if (rebind || sessionContextStale(session, Date.now())) {
      const { alive } = await client.loadSession(
        session.openabSessionId,
        RUNTIME_CWD,
        nextContext.mcpServers,
        nextContext.systemPrompt,
        nextContext.runtime,
      )

      session.contextDeliveredAt = Date.now()
      if (!alive)
        ({ fresh, defaults: nextContext.runtime.defaults } = await noteLostInnerSession(
          session,
          nextContext.runtime.defaults,
        ))
      if (activeTurn.cancelled) return { stopReason: 'cancelled', unsent: true }
      // Transport routing only; runtime admission owns execution.
      if (rebind) {
        session.client = client
        observeSession(session)
      }
    }
    const attachments = await materializeRuntimeAttachments(
      args.teamId,
      args.conversationOwnerUserId ?? args.userId,
      args.endpoint,
      args.attachments ?? [],
    )

    if (activeTurn.cancelled || (await isTurnRevoked(args.conversationId, args.turnKey)))
      return { stopReason: 'cancelled', unsent: true }
    const update = await instructionsUpdate(args.teamId, args.userId, args.conversationId, fresh)
    const putBack: (() => Promise<unknown>)[] = []
    const work = await backgroundWorkPrompt(session, args, putBack)
    const retracted = await retractedPrompt(session, work.lost === 'session_lost', putBack)
    const instructions = session.endpoint.provider === 'codex' ? '' : update.text
    const target = {
      teamId: session.teamId,
      conversationId: session.conversationId,
      userId: session.conversationOwnerUserId ?? session.userId,
      provider: session.endpoint.provider ?? 'claude-code',
      runtimeId: session.endpoint.runtimeId,
      runtimeUrl: session.endpoint.url,
      openabSessionId: session.openabSessionId,
    }
    const e2e = await e2eTurn(target)
    const { onTextDelta, onAgentUpdate } = args
    const text = redactedPromptUpdates(onTextDelta, onAgentUpdate, target, Boolean(e2e), session)

    if (args.renewRuntimeEnv)
      renewal = renewTurnCredentials({
        installed: nextContext.runtime.env,
        mint: args.renewRuntimeEnv,
        push: (expected, next) => pushSessionCredentials(target, expected, next),
      })
    // A refusal or transport failure does not grant authority to cancel or
    // replace the runtime session. Its snapshot remains the lifecycle source.
    args.onPromptSend()
    const send = (retractedNotice: string, message: string) =>
      client.prompt(
        session.openabSessionId,
        args.text,
        text.onTextDelta,
        text.onAgentUpdate,
        args.onPermissionRequest,
        () => {
          // Runtime admission, not a backend flag, selects the command whose
          // principal and cancellation route own subsequent output.
          Object.assign(session, nextContext)
          void update.given()
          session.activeTurn = activeTurn
          if (activeTurn.cancelled) client.cancel(session.openabSessionId)
        },
        {
          ...nextContext,
          instructionsUpdate: update.text,
          e2e,
          promptId: args.promptId,
          resendable: Boolean(args.freshSessionMessage),
        },
        attachments,
        promptLead(attachments.length > 0, retractedNotice, instructions, message),
      )
    const result = await send(retracted, work.message)
      .catch(resendWhenReplaced(session, args, nextContext.runtime, putBack, send))
      .catch(async (error: unknown) => {
        throw await promptFailure(error, session, nextContext.runtime.defaults, putBack)
      })
      .finally(() => text.flush())

    return { stopReason: await settledTurn(client, session, result, text.last()) }
  } finally {
    renewal?.stop()
    args.signal.removeEventListener('abort', onAbort)
    if (session.activeTurn === activeTurn) session.activeTurn = undefined
  }
}
