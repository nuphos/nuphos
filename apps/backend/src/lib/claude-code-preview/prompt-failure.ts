import { forgetConversationPreviewSession } from '@/lib/agent/db'
import { logError } from '@/lib/observability'

import { SESSION_NOT_FOUND } from './failure-words'
import { reasonToKeep } from './forgotten-failure'
import { OpenAbConnectError } from './openab-acp-connect'
import { acpErrorCode, OpenAbRpcError } from './openab-acp-errors'
import {
  codexAccountLookupFailed,
  historyBeyondCompaction,
  userSetupFailure,
} from './plain-failure'
import { refusal } from './runtime-refusal'
import { parseSessionConfigOptions } from './session-config-options'

import type { OpenAbAcpClient } from './openab-acp-client'
import type { RuntimeDefaults } from './openab-acp-session'
import type { TeamSession } from './team-openab-runtime'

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
 * A connection failure on a model the user added themselves (Custom, OpenAI-compatible) is their
 * endpoint's: mark it, so it is logged as a warning. The session says which model it runs.
 */
async function markOwnEndpointDown(
  error: unknown,
  client: Pick<OpenAbAcpClient, 'getSessionConfigOptions'> | undefined,
  openabSessionId: string,
): Promise<void> {
  if (!client || !(error instanceof Error) || userSetupFailure(error) !== 'provider_unreachable')
    return
  try {
    const { configOptions } = await client.getSessionConfigOptions(openabSessionId)
    const model = parseSessionConfigOptions(configOptions).find((option) => option.kind === 'model')

    if (model?.currentValue.startsWith('nuphos-custom/'))
      Object.assign(error, { ownEndpointDown: true })
  } catch {
    // Unknown model: the failure stays an error.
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
  session: Pick<TeamSession, 'conversationId' | 'teamId' | 'openabSessionId'> &
    Partial<Pick<TeamSession, 'client'>>,
  defaults?: RuntimeDefaults,
  putBack: (() => Promise<unknown>)[] = [],
): Promise<unknown> {
  await markOwnEndpointDown(error, session.client, session.openabSessionId)
  const refused =
    error instanceof OpenAbRpcError && (error.code === -32001 || connectionFull(error))

  if (refused || error instanceof OpenAbConnectError || codexAccountLookupFailed(error)) {
    // The prompt never reached the agent, or its account lookup kept it from the model: its resend still needs what this turn used up.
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
      await reasonToKeep(session.teamId, (error as Error).message),
    ).catch((writeError: unknown) => {
      logError('agent.openab_session.forget_failed', writeError, {
        team_id: session.teamId,
        session_id: session.conversationId,
        openab_session_id: session.openabSessionId,
      })
    })

  return error
}
