import { attentionInputRequests } from './pending-decision'
import { agentConversations } from './shared'

import type { AgentConversation } from './shared'
import type { ComputerDesktop, InputRequest } from './pending-decision'

const screen = ({ deviceId, display }: ComputerDesktop) => `${deviceId}:${String(display)}`

/**
 * One card per screen: of the open `computer` cards for the same display of a computer, in
 * whichever Tasks asked, only the oldest is listed. A row left with nothing to answer drops out.
 */
export function oneCardPerDesktop<T extends { inputRequests?: InputRequest[] }>(rows: T[]): T[] {
  const oldest = new Map<string, InputRequest>()

  for (const request of rows.flatMap((row) => row.inputRequests ?? []))
    if (request.desktop) {
      const first = oldest.get(screen(request.desktop))

      if (!first || request.askedAt < first.askedAt) oldest.set(screen(request.desktop), request)
    }

  return rows.flatMap((row) => {
    const requests = row.inputRequests?.filter(
      (request) => !request.desktop || oldest.get(screen(request.desktop)) === request,
    )

    return requests?.length === row.inputRequests?.length || requests?.length
      ? [{ ...row, inputRequests: requests }]
      : []
  })
}

/** The owner's other Tasks' open `computer` cards for the same screen, to answer with this one. */
export async function cardsOnSameScreen(
  { userId, sessionId }: AgentConversation,
  desktop: ComputerDesktop,
): Promise<{ conversation: AgentConversation; requestId: string }[]> {
  const others = await agentConversations()
    .find({
      userId,
      sessionId: { $ne: sessionId },
      'inputRequests.desktop.deviceId': desktop.deviceId,
    })
    .toArray()

  return others.flatMap((conversation) =>
    (conversation.inputRequests ?? [])
      .filter(
        (request) =>
          request.status === 'open' &&
          request.desktop &&
          screen(request.desktop) === screen(desktop),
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
