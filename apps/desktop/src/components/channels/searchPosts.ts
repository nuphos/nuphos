import { stripMarkdown } from '../../lib/agentStopNotification.ts'
import { searchMatch } from '../../lib/searchMatch.ts'
import { excerptStart } from '../../views/inbox/mentionExcerpt.ts'
import { parseMessageMetadata } from '../agent/panel/messageMetadata.ts'

import { textOf } from './channelReply.ts'
import { isChannelRecord, speaksInChannel } from './channelSpeakers.ts'

import type { AgentPersistedMessage } from '../../api/agent-types'

type Post = { id: string; author: string; at: number; words: string[] }
export type Hit = { id: string; author: string; at: number; excerpt: string }

/** The posts a search looks in, newest first: what people and Bots said, not the chat's records. */
export function searchablePosts(messages: AgentPersistedMessage[]): Post[] {
  const posts = new Map<string, Post>()

  // A later copy of a post wins: the chat on screen has its edits, pages read before may not.
  for (const message of messages) {
    if (message.unreadable) continue
    const metadata = parseMessageMetadata(message.metadata)
    const text = textOf(message)

    if (!text || !metadata || !speaksInChannel(metadata.sender) || isChannelRecord(metadata.sender))
      continue
    posts.set(message.id, {
      id: message.id,
      author: metadata.sender.displayName,
      at: Date.parse(metadata.sentAt ?? message.createdAt) || 0,
      // As it reads first, then as written: code is left out of the plain words.
      words: [stripMarkdown(text), text.replace(/\s+/g, ' ')],
    })
  }

  return [...posts.values()].reverse()
}

/** The posts with `query` in them, each with the words around it. */
export function searchPosts(posts: Post[], query: string): Hit[] {
  return posts.flatMap(({ words, ...post }) => {
    for (const text of words) {
      const match = searchMatch(text, query)

      if (!match) continue
      const start = excerptStart(text, match.start)

      return [{ ...post, excerpt: (start > 0 ? '…' : '') + text.slice(start, start + 300) }]
    }

    return []
  })
}
