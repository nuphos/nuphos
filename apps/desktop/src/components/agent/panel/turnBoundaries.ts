import type { Message, Tab } from './model.ts'
import type { Part } from './parts.ts'

/** Stored messages with nothing to show stay in tab.messages to keep their
 * conversation index, but are not drawn. An autonomous turn shows its header
 * before any output. */
export function isShownMessage(
  message: Pick<Message, 'turnOrigin'> & { parts: readonly unknown[] },
): boolean {
  return message.parts.length > 0 || message.turnOrigin === 'autonomous'
}

/**
 * The id of the reply a tab's stream opens: the stream's own, which is the id the
 * backend stores that reply under. The stored transcript then replaces the live
 * reply as the same message, and what the person typed in a card in it stays.
 * Once the stream has a reply under that id, a later one gets an id of its own.
 */
export function replyId(tab: Pick<Tab, 'streamId' | 'messages'>, newId: () => string): string {
  const id = tab.streamId

  return id && !tab.messages.some((message) => message.id === id) ? id : newId()
}

/** Stream output extends the open assistant message. A user message closes it,
 * so the next output opens a new one. Returns `messages` itself when nothing
 * changed. */
export function updateCurrentAssistantParts(
  messages: Message[],
  newId: () => string,
  update: (parts: Part[]) => Part[],
): Message[] {
  const last = messages.at(-1)
  const open = last?.role === 'assistant' ? last : undefined
  const parts = open?.parts ?? []
  const nextParts = update(parts)

  if (nextParts === parts) return messages
  if (open) return [...messages.slice(0, -1), { ...open, parts: nextParts }]

  return [...messages, { id: newId(), role: 'assistant', parts: nextParts }]
}

/** The open reply already says why its turn failed, with the backend's classified
 * cause and actions, so the failure needs no second, raw error line. */
export function openReplyExplainsFailure(messages: Message[]): boolean {
  const last = messages.at(-1)

  return last?.role === 'assistant' && last.parts.some((part) => part.type === 'turn-interrupted')
}

/**
 * Applies a run's turn-start frame: the user input that opened the run. The
 * device that sent it already holds it and keeps its own copy. Any other
 * device appends it, which closes the previous answer. Whatever followed the
 * input locally is dropped, since the replay that carries this frame rebuilds
 * it from frame 0.
 */
export function startUserTurn(tab: Tab, streamId: string, input: Message[]): Tab {
  if (tab.streamId !== streamId) return tab
  const users = input.filter((message) => message.role === 'user')

  if (users.length === 0) return tab
  const ids = new Set(users.map((message) => message.id))
  const anchor = tab.messages.findIndex((message) => ids.has(message.id))
  const local = new Map(tab.messages.map((message) => [message.id, message]))
  const messages = [
    ...(anchor < 0 ? tab.messages : tab.messages.slice(0, anchor)),
    ...users.map((message) => {
      const own = local.get(message.id)

      return own ? (message.metadata ? { ...own, metadata: message.metadata } : own) : message
    }),
  ]

  if (
    messages.length === tab.messages.length &&
    messages.every((message, index) => message === tab.messages[index])
  )
    return tab

  return { ...tab, messages }
}

/**
 * Applies a run's transcript-tail frame: the stored copy of the turn, starting
 * at conversation index `firstIndex`. It replaces whatever the stream built
 * from there on and leaves earlier history alone. A tail that does not meet
 * the loaded history is ignored; the catch-up fetch reconciles it.
 */
export function applyTranscriptTail(
  tab: Tab,
  streamId: string,
  tail: Message[],
  firstIndex: number,
): Tab {
  if (tab.streamId !== streamId) return tab
  const kept = firstIndex - (tab.historyBaseIndex ?? 0)
  // Already held before `kept`: the tab missed a turn the server stored in between (#5411).
  const held = new Set(tab.messages.slice(0, Math.max(kept, 0)).map((message) => message.id))

  if (kept < 0 || kept > tab.messages.length || tail.some((message) => held.has(message.id)))
    return tab

  return { ...tab, messages: [...tab.messages.slice(0, kept), ...tail] }
}
