// The turn that was open when its replica let go of the session, on the replica
// that adopted it.
import { invokeUpdateHandler } from './autonomous-session-observer'
import { parseSessionExecutionState } from './runtime-execution-snapshot'
import { closeAutonomousTranscript } from './team-openab-runtime'

import type { OpenAbSessionUpdate } from './openab-acp-client'
import type { TeamSession } from './team-openab-runtime'

const ENDED_UNATTACHED =
  'The connection to the agent was lost while it worked, so the end of its reply is missing. Send a message to continue.'

/**
 * Carry a handed-over turn from here on, though it has said nothing yet: its
 * run holds the lease that hands it on if this replica dies too. A turn that
 * ended while no replica was attached sends nothing more, and the runtime does
 * not keep what it said, so the conversation is told.
 */
export async function carryOpenTurn(session: TeamSession): Promise<void> {
  session.autonomousTranscriptOpen = true
  await invokeUpdateHandler(session, { kind: 'adopted' })
  const state = await session.client
    .getSessionExecutionState(session.openabSessionId)
    .then((value) => parseSessionExecutionState(value).state)
    .catch(() => 'unknown')

  if (state === 'active') return
  const end: OpenAbSessionUpdate =
    state === 'unknown'
      ? { kind: 'complete' }
      : { kind: 'interrupted', reason: 'ended_unattached', message: ENDED_UNATTACHED }

  // Its end may have arrived here meanwhile; then there is nothing to tell.
  await invokeUpdateHandler(
    session,
    closeAutonomousTranscript(session, end) ? end : { kind: 'complete' },
  )
}
