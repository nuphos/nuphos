import { attentionInputRequests } from '../../lib/agentInputRequests.ts'
import { runtimeTypingIn, runtimeTurnActive } from '../../lib/runtimeExecution.ts'
import { subAgentState } from '../../lib/subAgentState.ts'
import { activityOf } from '../sidebar/bot-activity.ts'

import { pendingToolApprovals } from './toolApprovals.ts'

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
  | { kind: 'turn'; step: Step; reason: 'chat' | 'report' | 'other'; kids: Run[] }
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
 * The words the chat's typing bubble shows: the step's own, and the last ones
 * through the quiet between two calls, where nothing runs, so the dots do not
 * flash back. Empty is the dots: a step that says nothing about itself is not
 * the last sentence still going, a bubble that is closed forgets what it said,
 * so the next turn starts over, and a turn blocked on a question is not running
 * a step any more — its card in the chat is what answers it.
 */
export function heldWords(
  previous: string,
  runtimeState: RuntimeExecution | undefined,
  open: boolean,
): string {
  if (!open || runtimeState?.requests?.length) return ''
  const step = stepOf(runtimeState)

  if (step.kind === 'words') return step.text

  return step.kind === 'thinking' ? previous : ''
}

/** The sub-agents still at work or asking, in their listed order. */
export function activeKids(kids: Run[]): Run[] {
  return kids.filter((kid) => subAgentState(kid.conversation, kid.runtimeState) !== 'done')
}

/**
 * Why the Bot's own turn runs: a post in this chat, a sub-agent's report (the
 * Bot's newest message came from one of its sub-agents), or something else,
 * such as a schedule.
 */
function reasonOf(bot: Run, kids: Run[], channelId: string): 'chat' | 'report' | 'other' {
  if (runtimeTypingIn(bot.runtimeState, channelId)) return 'chat'
  const from = bot.conversation.lastMessage?.from

  return from && kids.some((kid) => kid.conversation.title === from) ? 'report' : 'other'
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
    ...[...(bot ? [bot] : []), ...kids].flatMap((run) => attentionInputRequests(run.conversation)),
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
  )
    return {
      kind: 'turn',
      // The Bot's own words are already the chat's latest post; its tools say more.
      step: stepOf(bot.runtimeState),
      reason: reasonOf(bot, kids, channelId),
      kids: working,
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
