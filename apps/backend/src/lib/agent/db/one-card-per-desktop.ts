import { attentionInputRequests } from './pending-decision'
import { loadLinks } from './resource-links'
import { agentConversations } from './shared'

import type { AgentConversation } from './shared'
import type { ComputerDesktop, InputRequest } from './pending-decision'

type Owned = { userId?: string; teamId?: string }

/** The owner's screen a card is for; the cards of one are asked and answered together. */
const screen = (row: Owned, { deviceId, display }: ComputerDesktop) =>
  `${row.teamId ?? ''}:${row.userId ?? ''}:${deviceId}:${String(display)}`

/**
 * One card per screen: of the open `computer` cards for the same display of a computer, in
 * whichever Tasks asked, only the oldest is listed. A row left with nothing to answer drops out.
 */
export function oneCardPerDesktop<T extends Owned & { inputRequests?: InputRequest[] }>(
  rows: T[],
): T[] {
  const oldest = new Map<string, InputRequest>()

  for (const row of rows)
    for (const request of row.inputRequests ?? [])
      if (request.desktop) {
        const key = screen(row, request.desktop)
        const first = oldest.get(key)

        if (!first || request.askedAt < first.askedAt) oldest.set(key, request)
      }

  return rows.flatMap((row) => {
    const requests = row.inputRequests?.filter(
      (request) => !request.desktop || oldest.get(screen(row, request.desktop)) === request,
    )

    return requests?.length === row.inputRequests?.length || requests?.length
      ? [{ ...row, inputRequests: requests }]
      : []
  })
}

/** The owner's other Tasks' open `computer` cards for the same screen, to answer with this one. */
export async function cardsOnSameScreen(
  self: AgentConversation,
  desktop: ComputerDesktop,
): Promise<{ conversation: AgentConversation; requestId: string }[]> {
  const others = await agentConversations()
    .find({
      userId: self.userId,
      teamId: self.teamId,
      sessionId: { $ne: self.sessionId },
      'inputRequests.desktop.deviceId': desktop.deviceId,
    })
    .toArray()

  await loadLinks(others)

  return others.flatMap((conversation) =>
    (conversation.inputRequests ?? [])
      .filter(
        (request) =>
          request.status === 'open' &&
          request.desktop &&
          screen(conversation, request.desktop) === screen(self, desktop),
      )
      .map((request) => ({ conversation, requestId: request.id })),
  )
}

/** The Inbox's rows: each with the requests that need attention, one card per screen. */
export function attentionRows(rows: AgentConversation[]): AgentConversation[] {
  return oneCardPerDesktop(
    rows.map((row) => ({ ...row, inputRequests: attentionInputRequests(row) })),
  )
}
