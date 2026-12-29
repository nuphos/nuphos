import { useEffect, useState } from 'react'

import { api } from '../../api'
import { queryClient } from '../../lib/query/client'
import { queryKeys } from '../../lib/query/keys'

import { afterFailedCheck } from './channelKindRetry'

import type { AgentConversation } from '../../api'

// What is known to be a channel, so opening one never shows an agent first.
const known = new Map<string, boolean>()

/**
 * A session whose kind is known before any list has it: a channel just created,
 * or a conversation the agent panel itself reports, which is never a channel.
 */
export function markChannel(sessionId: string, channel = true) {
  known.set(sessionId, channel)
}

// Chats opened in the panel before the server stored them.
const unstored = new Set<string>()

/** A chat still being sent for the first time: reading it from the server finds nothing. */
export function markUnstored(sessionId: string) {
  unstored.add(sessionId)
}

export const isUnstored = (sessionId: string) => unstored.has(sessionId)

/** The server lists the chat, so it has stored it. */
export function markStored(sessionId: string) {
  unstored.delete(sessionId)
}

/** Whether a session is a channel, from what is cached; undefined while unknown. */
export function cachedIsChannel(teamId: string, sessionId: string): boolean | undefined {
  if (known.has(sessionId)) return known.get(sessionId)
  const listed = queryClient
    .getQueryData<AgentConversation[]>(queryKeys.agentSessions(teamId))
    ?.find((conversation) => conversation.sessionId === sessionId)

  return listed ? listed.kind === 'channel' : undefined
}

const failures = new Map<string, number>()

/**
 * Whether a session is a channel: from what is cached, else from its detail.
 * Undefined while unknown, so the caller shows neither view: a channel opened
 * as an agent would offer a composer that talks to no agent.
 */
export function useIsChannel(
  teamId: string | undefined,
  sessionId: string | null | undefined,
): boolean | undefined {
  const [attempt, setAttempt] = useState(0)
  const answer = teamId && sessionId ? cachedIsChannel(teamId, sessionId) : false

  useEffect(() => {
    if (!teamId || !sessionId || answer !== undefined) return
    let live = true
    let retry: number | undefined

    api
      .agentGetConversation(sessionId, teamId, { tail: 1, messages: 'omit', runtimeState: 'omit' })
      .then(
        (detail) => {
          known.set(sessionId, detail.kind === 'channel')
          if (live) setAttempt((n) => n + 1)
        },
        (err: unknown) => {
          const { tries, givenUp, delayMs } = afterFailedCheck(err, failures.get(sessionId) ?? 0)

          failures.set(sessionId, tries)
          if (givenUp) known.set(sessionId, false)
          if (live) retry = window.setTimeout(() => setAttempt((n) => n + 1), delayMs)
        },
      )

    return () => {
      live = false
      window.clearTimeout(retry)
    }
  }, [teamId, sessionId, answer, attempt])

  return answer
}
