import { forgetConversationPreviewSession } from '@/lib/agent/db'
import { logError, logEvent } from '@/lib/observability'

import { OpenAbConnectError } from './openab-acp-connect'
import { acpErrorCode, OpenAbRpcError } from './openab-acp-errors'
import { codexAccountLookupFailed, historyBeyondCompaction } from './plain-failure'
import { refusal } from './runtime-refusal'

import type { RuntimeDefaults } from './openab-acp-session'
import type { TeamSession } from './team-openab-runtime'

/** claude-agent-acp's plain "Session not found", which the ACP SDK relays under -32603. */
const SESSION_NOT_FOUND = /(?:^|\n)> Session not found$/u

/**
 * The agent answered that it does not hold the session: ACP's "resource not found", or
 * claude-agent-acp's "Session not found". The gateway's own -32002 ("Not initialized") is about
 * the transport, so a -32002 must carry the agent's wording too.
 */
export function agentLostSession(error: unknown): boolean {
  if (!(error instanceof OpenAbRpcError)) return false
  if (acpErrorCode(error) === -32002) return error.message.includes('Resource not found')

  return SESSION_NOT_FOUND.test(error.message)
}

/**
 * The runtime runs a limited number of prompts per connection, which every conversation on it
 * shares, and turns down the next one before it reaches the agent.
 */
const connectionFull = (error: OpenAbRpcError) =>
  error.kind
    ? error.kind === 'too_many_prompts'
    : error.code === -32000 && error.message.startsWith('Too many in-flight prompts')

/**
 * Codex looks up the ChatGPT account's workspace as its session opens and before model requests,
 * and that lookup fails now and then (openai/codex#67205). Sends the prompt once more, unless
 * `mayResend` says the turn already said or ran something, so no tool can run twice.
 */
export async function resendIfAccountUnchecked<T>(
  send: () => Promise<T>,
  mayResend: () => Promise<boolean>,
  session: Pick<TeamSession, 'conversationId' | 'teamId'>,
): Promise<T> {
  try {
    return await send()
  } catch (error) {
    if (!codexAccountLookupFailed(error) || !(await mayResend())) throw error
    logEvent('warn', 'agent.chat.codex_account_resend', {
      team_id: session.teamId,
      session_id: session.conversationId,
    })

    return send()
  }
}

/**
 * What a failed prompt throws. The runtime's own busy rejection means another turn won the race
 * since admission was checked, or its connection has no room for one more. A runtime before 0.1.62
 * keeps prompting a session its agent lost, and a history too large to compact never gets smaller,
 * so every later message would fail the same way: forget the session, and the next one opens a new
 * one, which starts from the recent history.
 */
export async function promptFailure(
  error: unknown,
  session: Pick<TeamSession, 'conversationId' | 'teamId' | 'openabSessionId'>,
  defaults?: RuntimeDefaults,
  putBack: (() => Promise<unknown>)[] = [],
): Promise<unknown> {
  const refused =
    error instanceof OpenAbRpcError && (error.code === -32001 || connectionFull(error))

  if (refused || error instanceof OpenAbConnectError) {
    // The prompt never reached the agent: its resend still needs what this turn used up.
    // A failed write must not replace the refusal: it is what gets the message sent again.
    await Promise.all(putBack.map((restore) => restore())).catch((writeError: unknown) => {
      logError('agent.openab_session.put_back_failed', writeError, {
        team_id: session.teamId,
        session_id: session.conversationId,
        openab_session_id: session.openabSessionId,
      })
    })

    return refused ? refusal(error.message) : error
  }
  // A failed write must not replace the agent's error; the next message forgets it again.
  if (agentLostSession(error) || historyBeyondCompaction(error))
    await forgetConversationPreviewSession(
      session.conversationId,
      session.teamId,
      session.openabSessionId,
      defaults,
    ).catch((writeError: unknown) => {
      logError('agent.openab_session.forget_failed', writeError, {
        team_id: session.teamId,
        session_id: session.conversationId,
        openab_session_id: session.openabSessionId,
      })
    })

  return error
}
