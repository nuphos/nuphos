import { logEvent } from '@/lib/observability'

import { backgroundWorkPrompt, noteLostInnerSession } from './background-work'
import { OpenAbRpcError } from './openab-acp-errors'

import type { RuntimeDefaults } from './openab-acp-session'
import type { TeamSession } from './team-openab-runtime'

/** The runtime's words for a prompt it did not run because it had just replaced the session. */
const SESSION_REPLACED = 'Session replaced; the prompt was not run'

/** What goes ahead of the user's words in a prompt. */
export const promptLead = (
  hasAttachments: boolean,
  retracted: string,
  instructions: string,
  message: string,
): string =>
  [
    hasAttachments
      ? 'Attached files are already on this runtime. Use your native image/file reading tools to inspect them before answering.'
      : '',
    retracted,
    instructions,
    // Last: it ends with the current message's header, nearest its words.
    message,
  ]
    .filter(Boolean)
    .join('\n\n')

/** Sends a handed-back prompt again, now with the history the new session lacks. */
export const resendWhenReplaced =
  <T>(
    session: TeamSession,
    args: Parameters<typeof backgroundWorkPrompt>[1],
    runtime: { defaults?: RuntimeDefaults },
    putBack: (() => Promise<unknown>)[],
    send: (retractedNotice: string, message: string) => Promise<T>,
  ) =>
  async (error: unknown): Promise<T> => {
    if (!(error instanceof OpenAbRpcError && error.message.includes(SESSION_REPLACED))) throw error
    logEvent('warn', 'agent.openab_session.inner_session_lost', {
      team_id: session.teamId,
      session_id: session.conversationId,
      openab_session_id: session.openabSessionId,
    })
    runtime.defaults = (await noteLostInnerSession(session, runtime.defaults)).defaults
    const { message } = await backgroundWorkPrompt(session, args, putBack)

    return send('', message)
  }
