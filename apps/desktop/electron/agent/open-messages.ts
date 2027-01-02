import { openConversation } from '../vault/conversation.ts'
import { UNREADABLE } from '../vault/envelope.ts'

type Message = { parts: unknown[]; unreadable?: boolean }

const textAt = (message: Message | undefined, index: number) =>
  (message?.parts[index] as { text?: unknown } | undefined)?.text

/**
 * A page of messages opened for this conversation. One whose text could not be opened is marked:
 * its text then says why, and is not the message. The same words typed by a person are not.
 */
export async function openMessages<T extends { messages: Message[] }>(
  teamId: string | undefined,
  sessionId: string,
  page: T,
): Promise<T> {
  const opened = await openConversation(teamId, sessionId, page)

  // Nothing was sealed, or the read left the messages out.
  if (opened === page || !opened.messages) return opened
  const messages = opened.messages.map((message, at) =>
    message.parts.some((_, index) => {
      const text = textAt(message, index)

      return (
        typeof text === 'string' &&
        text.includes(UNREADABLE) &&
        text !== textAt(page.messages[at], index)
      )
    })
      ? { ...message, unreadable: true }
      : message,
  )

  return { ...opened, messages }
}
