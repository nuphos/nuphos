import { attentionInputRequests } from '../../lib/agentInputRequests.ts'
import { chatRowIndicator, runtimeTurnActive } from '../../lib/runtimeExecution.ts'
import { subAgentState } from '../../lib/subAgentState.ts'

import type { AgentConversation } from '../../api/agent-types.ts'
import type { RuntimeExecution } from '../../lib/runtimeExecution.ts'

export type Run = { conversation: AgentConversation; runtimeState: RuntimeExecution | undefined }

/** What a Bot is doing: a question, its turn, a sub-agent's, its setup, then background work. */
export type Activity =
  | { kind: 'idle' }
  | { kind: 'onboarding' }
  | { kind: 'asking' }
  | { kind: 'working'; run: Run }
  | { kind: 'background'; run: Run | undefined }
  | { kind: 'error' }

export function activityOf(bot: Run | undefined, kids: Run[]): Activity {
  const runs = [...(bot ? [bot] : []), ...kids]

  if (runs.some((run) => attentionInputRequests(run.conversation).length > 0))
    return { kind: 'asking' }
  if (bot && runtimeTurnActive(bot.runtimeState)) return { kind: 'working', run: bot }
  const busy = kids.find((kid) => runtimeTurnActive(kid.runtimeState))

  if (busy) return { kind: 'working', run: busy }
  // A Bot whose setup chat was never opened says so only while nothing runs: a working Bot shows
  // it works, and once the chat was opened its setup questions wait there, not in the row.
  if (
    bot?.conversation.botOnboarding === 'pending' &&
    chatRowIndicator(bot.runtimeState, false) !== 'error'
  )
    return { kind: 'onboarding' }
  const indicator = chatRowIndicator(bot?.runtimeState, false)

  // The chat explains a failure in plain words; the run's label is raw transport text.
  if (indicator === 'error') return { kind: 'error' }
  if (
    indicator === 'background' ||
    kids.some((kid) => subAgentState(kid.conversation, kid.runtimeState) === 'running')
  )
    return {
      kind: 'background',
      run:
        kids.find((kid) => subAgentState(kid.conversation, kid.runtimeState) === 'running') ?? bot,
    }

  return { kind: 'idle' }
}
