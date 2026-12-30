import { pendingToolApprovals } from '../../components/channels/toolApprovals.ts'
import { t } from '../../i18n/index.ts'
import { attentionInputRequests, isSnoozed } from '../../lib/agentInputRequests.ts'
import { nearestBot } from '../../lib/nearestBot.ts'

import type { AgentConversation, AgentInputRequest } from '../../api/agent-types'
import type { RuntimeExecution } from '../../lib/runtimeExecution.ts'

/**
 * One row of the Inbox: an open question and the conversation that asked it,
 * with the Bot that conversation works under when it is a Bot's task.
 */
export type InboxQuestion = {
  conversation: AgentConversation
  request: AgentInputRequest
  bot?: AgentConversation
}

/** The category of the row a pending tool approval is listed as: the Desktop's own, never the server's. */
export const TOOL_APPROVAL = 'tool-approval'

/** Whether a row is a tool approval, which only its own card answers. */
export const isToolApprovalRow = (row: InboxQuestion) => row.request.category === TOOL_APPROVAL

/** Where tool approvals come from: the runtime states the Desktop holds, for the conversations it lists. */
export type ToolApprovals = {
  conversations: readonly AgentConversation[]
  states: ReadonlyMap<string, RuntimeExecution>
}

/** The rows of the tool calls the viewer's conversations wait on, each answered with the call's id. */
function toolApprovalRows(
  { conversations, states }: ToolApprovals,
  botOf?: (conversation: AgentConversation) => AgentConversation | undefined,
): InboxQuestion[] {
  return conversations
    .filter((conversation) => conversation.isOwner)
    .flatMap((conversation) => {
      const bot = botOf?.(conversation)

      return pendingToolApprovals(states.get(conversation.sessionId)).map((approval) => ({
        conversation,
        bot,
        request: {
          id: `${TOOL_APPROVAL}:${approval.waitId}`,
          category: TOOL_APPROVAL,
          question: approval.title
            ? t('Authorization required — {reason}', { reason: approval.title })
            : t('Authorization required'),
          body: approval.description || undefined,
          toolCallId: approval.toolCallId,
          input: approval.input,
          askedAt: new Date(approval.at).toISOString(),
          status: 'open' as const,
        },
      }))
    })
}

/** The Bot a task works under, as the sidebar files it; a Bot itself works under none. */
export function botAbove(
  conversation: AgentConversation,
  byId: ReadonlyMap<string, AgentConversation>,
  isBot: (conversation: AgentConversation) => boolean,
): AgentConversation | undefined {
  if (isBot(conversation)) return undefined

  return nearestBot(
    conversation.parentSessionId,
    (id) => byId.get(id),
    isBot,
    (row) => row.parentSessionId,
  )
}

/** Who a row is listed under: its Bot, else the conversation that asked. */
export const inboxSource = (row: InboxQuestion): AgentConversation => row.bot ?? row.conversation

/**
 * One card per screen, as they are answered together: of the `computer` cards for the same
 * display of a computer, in whichever Tasks asked, only the oldest is a row.
 */
function oneCardPerDesktop(rows: InboxQuestion[]): InboxQuestion[] {
  const screen = ({ request }: InboxQuestion) =>
    request.desktop && `${request.desktop.deviceId}:${String(request.desktop.display)}`
  const oldestFirst = rows.toSorted((a, b) => a.request.askedAt.localeCompare(b.request.askedAt))
  const cards = new Map(oldestFirst.toReversed().map((row) => [screen(row), row]))

  return rows.filter((row) => !row.request.desktop || cards.get(screen(row)) === row)
}

/**
 * The Inbox's rows: every open question waiting on the viewer as its
 * conversation's owner, once those answered on this device are set aside,
 * grouped by the Bot that asked or whose task did, else by the Task that asked.
 * The newest question leads, and brings the rest of its group with it. The badge counts these.
 * A snoozed question is not among them until its time; with `snoozed`, only those are.
 * With `approvals`, the tool calls the viewer's conversations wait on are rows too.
 */
export function inboxQuestions(
  conversations: readonly AgentConversation[],
  answered: ReadonlyMap<string, number>,
  botOf?: (conversation: AgentConversation) => AgentConversation | undefined,
  {
    snoozed = false,
    now = Date.now(),
    approvals,
  }: { snoozed?: boolean; now?: number; approvals?: ToolApprovals } = {},
): InboxQuestion[] {
  const asked = conversations
    .filter((conversation) => conversation.isOwner)
    .flatMap((conversation) => {
      const bot = botOf?.(conversation)

      return attentionInputRequests(conversation).map((request) => ({
        conversation,
        request,
        bot,
      }))
    })
  const newest = [
    ...oneCardPerDesktop(asked),
    // A tool approval cannot be snoozed, so it is among the rows only while they are not.
    ...(approvals && !snoozed ? toolApprovalRows(approvals, botOf) : []),
  ]
    .filter(({ request }) => !answered.has(request.id) && isSnoozed(request, now) === snoozed)
    .sort((a, b) => b.request.askedAt.localeCompare(a.request.askedAt))
  const order = [...new Set(newest.map((row) => inboxSource(row).sessionId))]

  return order.flatMap((id) => newest.filter((row) => inboxSource(row).sessionId === id))
}

/** {@link inboxQuestions} as the sidebar lists them: one group per Bot or Task. */
export function inboxGroups(rows: readonly InboxQuestion[]): InboxQuestion[][] {
  const groups: InboxQuestion[][] = []

  for (const row of rows) {
    const last = groups.at(-1)

    if (last && inboxSource(last[0]).sessionId === inboxSource(row).sessionId) last.push(row)
    else groups.push([row])
  }

  return groups
}

/** How many rows {@link inboxQuestions} has. */
export function inboxCount(
  conversations: readonly AgentConversation[],
  answered: ReadonlyMap<string, number>,
  now?: number,
  approvals?: ToolApprovals,
): number {
  return inboxQuestions(conversations, answered, undefined, { now, approvals }).length
}

/**
 * The answered questions a listing settles: those it no longer has open, and
 * those past their deadline, which the listing then shows as they are.
 */
export function answeredIn(
  conversations: readonly AgentConversation[],
  answered: ReadonlyMap<string, number>,
  now: number,
): string[] {
  const open = new Set(
    conversations.flatMap((conversation) => attentionInputRequests(conversation).map((r) => r.id)),
  )

  return [...answered].filter(([id, until]) => !open.has(id) || until < now).map(([id]) => id)
}

/** The rows the Inbox shows for a search: those whose question, details or conversation title has it. */
export function shownQuestions(rows: readonly InboxQuestion[], query: string): InboxQuestion[] {
  const needle = query.trim().toLowerCase()

  return rows.filter(
    ({ conversation, request }) =>
      !needle ||
      [request.question, request.body, conversation.title].some((text) =>
        text?.toLowerCase().includes(needle),
      ),
  )
}

/** The row the Inbox opens: the selected one while it is listed, else the first. */
export function openQuestion(
  rows: readonly InboxQuestion[],
  selected: string | null,
): InboxQuestion | undefined {
  return rows.find((row) => row.request.id === selected) ?? rows[0]
}
