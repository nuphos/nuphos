import { waitingInputRequests } from '../../lib/agentInputRequests.ts'
import { runtimeTypingIn, runtimeTurnActive } from '../../lib/runtimeExecution.ts'
import { subAgentState } from '../../lib/subAgentState.ts'
import { activityOf } from '../sidebar/bot-activity.ts'

import { pendingToolApprovals } from './toolApprovals.ts'

import type { AgentConversation } from '../../api/agent-types.ts'
import type { RuntimeExecution } from '../../lib/runtimeExecution.ts'
import type { Run } from '../sidebar/bot-activity.ts'

/** What a run is doing right now, as specific as its runtime says. */
export type Step =
  /** The agent's own plain words: the step it described, or its plan entry. */
  | { kind: 'words'; text: string }
  | { kind: 'command'; command: string }
  | { kind: 'tool'; title: string }
  | { kind: 'thinking' }

/**
 * What a Bot's chat says the Bot is doing, from the same reading as its row in
 * the sidebar. Null when the Bot rests, or its row says something else (failed).
 */
export type BotWork =
  | { kind: 'turn'; step: Step; kids: Run[] }
  | { kind: 'onboarding'; kids: Run[] }
  | { kind: 'waiting'; kids: Run[] }
  | { kind: 'background'; kids: Run[] }
  | { kind: 'asking'; question: string; id: string; count: number; kids: Run[] }

const RUNNING = new Set(['running', 'in_progress', 'pending'])

/**
 * The run's current step: the words the agent put on the call it is running,
 * then the command in a shell, then the tool's own name.
 */
export function stepOf(runtimeState: RuntimeExecution | undefined): Step {
  const tools = [...(runtimeState?.tools ?? [])].reverse()
  // Why the call was made outranks what it runs: a command says only the latter.
  const said = tools.find((tool) => RUNNING.has(tool.status ?? '') && tool.description)

  if (said?.description) return { kind: 'words', text: oneLine(said.description) }
  const shell = tools.find((tool) => tool.terminal?.status === 'running' && tool.terminal.command)

  if (shell?.terminal?.command) return { kind: 'command', command: oneLine(shell.terminal.command) }
  const tool = tools.find((item) => RUNNING.has(item.status ?? '') && item.title)

  if (tool?.title) return { kind: 'tool', title: oneLine(tool.title) }
  if (runtimeState?.phase === 'plan' && runtimeState.label)
    return { kind: 'words', text: oneLine(runtimeState.label) }

  return { kind: 'thinking' }
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * What a chat's line says an agent is doing: the words its running step put on
 * itself, or the last words while a step describes none, so one line stands
 * through the work instead of falling back between two steps. A closed line
 * forgets, so the next turn never opens on the last one's words.
 */
export function heldWords(
  previous: string,
  runtimeState: RuntimeExecution | undefined,
  open: boolean,
): string {
  if (!open) return ''
  const step = stepOf(runtimeState)

  return step.kind === 'words' ? step.text : previous
}

/** The sub-agents still at work or asking, in their listed order. */
export function activeKids(kids: Run[]): Run[] {
  return kids.filter((kid) => subAgentState(kid.conversation, kid.runtimeState) !== 'done')
}

export function botWorkOf(bot: Run | undefined, kids: Run[], channelId: string): BotWork | null {
  const working = activeKids(kids)
  // Every open question of the Bot and the agents under it, the oldest first.
  // A tool call the Bot's turn waits on is asked too, by its title.
  const approvals = pendingToolApprovals(bot?.runtimeState).map((approval) => ({
    id: approval.toolCallId,
    question: approval.title,
    askedAt: new Date(approval.at).toISOString(),
  }))
  const open = [
    ...approvals,
    ...[...(bot ? [bot] : []), ...kids].flatMap((run) => waitingInputRequests(run.conversation)),
  ].sort((a, b) => a.askedAt.localeCompare(b.askedAt))
  const oldest = open.at(0)

  if (oldest)
    return {
      kind: 'asking',
      question: oldest.question,
      id: oldest.id,
      count: open.length,
      kids: working,
    }
  const activity = activityOf(bot, kids)

  if (activity.kind === 'onboarding') return { kind: 'onboarding', kids: working }

  if (
    activity.kind === 'working' &&
    bot &&
    activity.run === bot &&
    runtimeTurnActive(bot.runtimeState)
  ) {
    // A turn this chat did not wake is the Bot's own business: its face says it
    // works, and this chat is told only what still waits for someone here.
    if (runtimeTypingIn(bot.runtimeState, channelId))
      return {
        kind: 'turn',
        // The Bot's own words are already the chat's latest post; its tools say more.
        step: stepOf(bot.runtimeState),
        kids: working,
      }

    return working.length > 0 ? { kind: 'waiting', kids: working } : null
  }
  if (activity.kind === 'working') return { kind: 'waiting', kids: working }
  if (activity.kind === 'background')
    return working.length > 0
      ? { kind: 'waiting', kids: working }
      : { kind: 'background', kids: [] }

  return null
}

/**
 * When a run's reply started, as the chat list says. The backend's own runs give
 * an ISO time, the shared run store epoch milliseconds; anything else is unknown.
 */
export function runStartedAt(run: Run | undefined): number | undefined {
  const raw = run?.conversation.activeRun?.startedAt?.trim()

  if (!raw) return undefined
  const at = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw)

  return Number.isFinite(at) && at > 0 ? at : undefined
}

const earliest = (times: (number | undefined)[]) => {
  const known = times.filter((time): time is number => time !== undefined)

  return known.length > 0 ? Math.min(...known) : undefined
}

/**
 * When the Bot took up this work, from the runs themselves, so it reads the same
 * from anywhere and does not start over when the chat is opened. Undefined when
 * no run says: the row then shows no time rather than a wrong one. A question
 * has none: its card already stands in the chat at the time it was asked.
 */
export function workSince(work: BotWork | null, bot: Run | undefined): number | undefined {
  if (!work) return undefined
  if (work.kind === 'turn') return runStartedAt(bot)
  if (work.kind === 'waiting') return earliest(work.kids.map(runStartedAt))

  return undefined
}

/**
 * Every Task dispatched under `botId` (direct children and deeper sub-Tasks),
 * excluding Bots and channels.
 */
export function botDescendantIds(
  sessions: readonly Pick<AgentConversation, 'sessionId' | 'parentSessionId' | 'avatar' | 'kind'>[],
  botId: string,
): Set<string> {
  const kids = new Set<string>()
  let grew = true

  while (grew) {
    grew = false
    for (const row of sessions) {
      if (row.kind === 'channel' || row.avatar || kids.has(row.sessionId)) continue
      if (row.parentSessionId === botId || (row.parentSessionId && kids.has(row.parentSessionId))) {
        kids.add(row.sessionId)
        grew = true
      }
    }
  }

  return kids
}

function isMainTurnFallback(bot: Run | undefined, botPresenceState?: string): boolean {
  const state = bot?.runtimeState

  if (state)
    return runtimeTurnActive(state) && !state.requests?.length && !state.channelIds?.length

  return Boolean(bot?.conversation.activeRun) || botPresenceState === 'busy'
}

/**
 * Whether a 1:1 Bot chat should show its compact fallback working line
 * ("Handling it"): true when the Bot's main Task has an active turn or any
 * sub-Task under it is running, and the chat renders no other live indicator.
 */
export function botChatFallbackWorking({
  bot,
  kids,
  botPresenceState,
  channelId,
  hasBottomRunningTaskCard,
}: {
  bot: Run | undefined
  kids: Run[]
  botPresenceState?: string
  channelId: string
  hasBottomRunningTaskCard: boolean
}): boolean {
  if (hasBottomRunningTaskCard) return false
  // The chat already shows its live thinking/working line for this channel.
  if (
    bot?.runtimeState &&
    runtimeTypingIn(bot.runtimeState, channelId) &&
    !bot.runtimeState.requests?.length
  )
    return false
  if (isMainTurnFallback(bot, botPresenceState)) return true

  return kids.some((kid) => subAgentState(kid.conversation, kid.runtimeState) === 'running')
}
