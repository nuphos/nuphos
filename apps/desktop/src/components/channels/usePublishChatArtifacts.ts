import { useMemo } from 'react'

import { usePublishSessionArtifacts } from '../agent/artifacts/useSessionArtifacts'

import { postArtifacts } from './artifactsOfPost'

import type { AgentPersistedMessage } from '../../api'
import type { Message } from '../agent/panel/model'

/**
 * Publishes a chat's artifacts, from the Bot's turns and from its posts, so the
 * dock opens them. Returns the calls a post carries.
 */
export function usePublishChatArtifacts(
  channelId: string,
  botTurns: readonly Message[],
  posts: readonly AgentPersistedMessage[],
): ReadonlySet<string> {
  const posted = posts.flatMap((post): Message[] => {
    const parts = postArtifacts(post)

    return parts.length
      ? [{ id: post.id, role: 'user', parts, createdAt: Date.parse(post.createdAt ?? '') }]
      : []
  })
  // `posts` is a new array every render; publishing follows what it carries.
  const carried = posted
    .flatMap(({ id, parts }) => parts.map((part) => `${id}:${callOf(part)}`))
    .join()
  const chat = useMemo(() => {
    const underPosts = new Set(posted.flatMap(({ parts }) => parts.map(callOf)))
    // Each call once, as one version, in the order the chat showed them.
    const seen = new Set<string>()
    const published = [...botTurns, ...posted]
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
      .map((message) => ({
        ...message,
        parts: message.parts.filter((part) => {
          const call = callOf(part)

          if (!call) return true
          if (seen.has(call)) return false
          seen.add(call)

          return true
        }),
      }))

    return { published, underPosts }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botTurns, carried])

  usePublishSessionArtifacts(channelId, chat.published)

  return chat.underPosts
}

const callOf = (part: Message['parts'][number]) => (part.type === 'tool' ? part.toolCallId : '')
