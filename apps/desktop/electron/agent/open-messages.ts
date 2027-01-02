import { openConversation } from '../vault/conversation.ts'

type Message = { parts: unknown[]; unreadable?: boolean }

/**
 * A page of messages opened for this conversation. One whose text could not be opened is marked:
 * its text then says why, and is not the message. Only this device can tell, so nothing else marks
 * one: not its words, and not what the server sent.
 */
export async function openMessages<T extends { messages: Message[] }>(
  teamId: string | undefined,
  sessionId: string,
  page: T,
): Promise<T> {
  const failed = new Set<unknown>()
  const opened = await openConversation(teamId, sessionId, page, failed)

  // The read left the messages out.
  if (!opened.messages) return opened
  const messages = opened.messages.map((message, at) => ({
    ...message,
    unreadable: page.messages[at].parts.some((part) =>
      failed.has((part as { text?: unknown } | null)?.text),
    ),
  }))

  return { ...opened, messages }
}
