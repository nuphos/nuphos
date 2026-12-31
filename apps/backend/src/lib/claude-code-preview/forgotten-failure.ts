import { ObjectId } from 'mongodb'

import { liveAttachment } from '@/lib/agent/db/shared'
import { capabilities } from '@/lib/identity/encryption'
import { teams } from '@/lib/identity/shared'
import { logError } from '@/lib/observability'

import { shownErrorText } from './openab-acp-errors'
import { parseShownExecutionState } from './runtime-execution-snapshot'

import type { SessionExecutionState } from './runtime-execution-snapshot'
import type { AgentConversation } from '@/lib/agent/db/shared'

export const FIXED_REASON = 'The last turn failed and its session was closed'

/** What to keep of a failed turn: the agent's own words only if the team's setting is known to allow it. */
export async function reasonToKeep(teamId: string, message: string): Promise<string> {
  const team = ObjectId.isValid(teamId)
    ? await teams()
        .findOne({ _id: new ObjectId(teamId) }, { projection: { encryption: 1 } })
        .catch((error: unknown) => {
          logError('agent.openab_session.team_read_failed', error, { team_id: teamId })

          return null
        })
    : null

  return team && capabilities(team.encryption?.state).plaintextTurns
    ? shownErrorText(message).slice(0, 2_000)
    : FIXED_REASON
}

/**
 * The state of a conversation whose failed session was forgotten. It has no epoch: clients drop
 * the pushes of an older epoch once they see a new one, and no runtime sent this.
 */
export function forgottenFailureState(conversation: object): SessionExecutionState | null {
  const stored = conversation as Pick<AgentConversation, 'claudeCodePreview' | 'forgottenFailure'>
  const { forgottenFailure: message } = stored

  // A backend that does not know the field can attach the next session and leave it behind.
  if (!message || liveAttachment(stored)) return null
  const {
    epoch: _epoch,
    revision: _revision,
    ...state
  } = parseShownExecutionState({
    state: 'idle',
    schemaVersion: 2,
    phase: 'failed',
    label: 'Failed',
    actions: { send: true, cancel: false, steer: false },
    tools: [],
    lastOutcome: { error: { message } },
    epoch: 'forgotten',
    revision: 0,
  })

  return state
}
