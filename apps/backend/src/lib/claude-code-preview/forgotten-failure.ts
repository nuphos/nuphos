import { parseShownExecutionState } from './runtime-execution-snapshot'

import type { SessionExecutionState } from './runtime-execution-snapshot'

/**
 * The state of a conversation whose failed session was forgotten. It has no epoch: clients drop
 * the pushes of an older epoch once they see a new one, and no runtime sent this.
 */
export function forgottenFailureState(conversation: object): SessionExecutionState | null {
  const { forgottenFailure: message } = conversation as { forgottenFailure?: string }

  if (!message) return null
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
