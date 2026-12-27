import type { AgentConversation } from '../../api/agent-types.ts'

/** What the last listing showed: each chat's activity, and the newest activity of them all. */
export type SeenActivity = { seqs: ReadonlyMap<string, number>; newest: number }

export type BotPost = { chat: AgentConversation; speaker: string }

const activeAt = (row: AgentConversation) => Date.parse(row.lastActiveAt) || 0

export function seenActivity(
  seen: SeenActivity | null,
  rows: readonly AgentConversation[],
): SeenActivity {
  const seqs = new Map(seen?.seqs)

  // Never backwards: an older listing landing late must not make a post new again.
  for (const row of rows)
    seqs.set(row.sessionId, Math.max(seqs.get(row.sessionId) ?? 0, row.activitySeq ?? 0))

  return { seqs, newest: rows.reduce((at, row) => Math.max(at, activeAt(row)), seen?.newest ?? 0) }
}

/** The Bot that posted a chat's last message; undefined when a person did. */
function botSpeaker({ faces, group, lastMessage }: AgentConversation): string | undefined {
  if (!lastMessage || lastMessage.mine) return undefined
  const agents = (faces ?? []).filter((face) => face.agent)

  // A Bot's own chat has no one else to speak.
  if (!group && faces?.length === 1) return agents[0]?.name

  // The faces are whoever spoke last, so the sender is among them.
  return agents.find((face) => face.name === lastMessage.from)?.name
}

/**
 * The chats where a Bot posted since the last listing, by the phone push's rules (`notePost` in
 * the backend): a chat this person watches, not Slack's. With nothing seen yet, what the list
 * holds was already there.
 */
export function freshBotPosts(
  seen: SeenActivity | null,
  rows: readonly AgentConversation[],
): BotPost[] {
  if (!seen) return []

  return rows.flatMap((chat) => {
    if (chat.kind !== 'channel' || chat.external || !chat.watching) return []
    const seq = chat.activitySeq ?? 0
    const known = seen.seqs.get(chat.sessionId)

    if (seq <= (chat.readSeq ?? 0)) return []
    // A chat not listed before is news only by new activity, not by being joined or unarchived.
    if (known === undefined ? activeAt(chat) <= seen.newest : seq <= known) return []
    const speaker = botSpeaker(chat)

    return speaker ? [{ chat, speaker }] : []
  })
}
