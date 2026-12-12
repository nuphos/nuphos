// The backend's push of which conversations changed (#3523): a Bot chat on screen reads
// again as soon as it changes, instead of on a 4 s poll.
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'

import { queryKeys } from '../../lib/query/keys.ts'

import type { QueryClient } from '@tanstack/react-query'

type Change = {
  teamId: string
  sessionId: string | null
  connected?: boolean
  groupPhotoChanged?: boolean
}

// Teams whose push stream is up. Any other team's chats poll: before the first connect, while
// it is down (an error, a proxy that blocks it), or on a backend without it (#3914).
const connected = new Set<string>()

/** Whether a team's chats hear of their changes now, so they need no poll. */
export const pushed = (teamId: string) => connected.has(teamId)

const watchers = new Set<() => void>()
const watch = (changed: () => void) => {
  watchers.add(changed)

  return () => watchers.delete(changed)
}

/** `pushed`, re-rendering when it changes. */
export const usePushed = (teamId: string) => useSyncExternalStore(watch, () => pushed(teamId))

type Cached = { agents?: { sessionId: string }[] } | undefined

/**
 * One change: that chat reads again, and so does every chat that has it as a member, which shows
 * its name and face (renaming a Bot renames its chat). The stream coming up or going down reads
 * every chat of the team again, which also starts or stops its poll.
 */
export function applyChange(
  client: QueryClient,
  { teamId, sessionId, connected: up, groupPhotoChanged }: Change,
) {
  if (up !== undefined) {
    // Told again what it already knows (every view that asks to follow hears it): nothing to read.
    if (up === connected.has(teamId)) return
    if (up) connected.add(teamId)
    else connected.delete(teamId)
    for (const changed of watchers) changed()
  }
  // Older rows beyond the first page also need to catch up after a photo change.
  if (groupPhotoChanged)
    void client.invalidateQueries({ queryKey: queryKeys.agentSessions(teamId) })

  // That chat is known to be behind, so it reads it all without asking first (loadChannel).
  if (sessionId)
    client.setQueryData<{ revision: string }>(
      queryKeys.channel(teamId, sessionId),
      (last) => last && { ...last, revision: '' },
    )
  void client.invalidateQueries({
    queryKey: [...queryKeys.team(teamId), 'channel'],
    predicate: ({ queryKey, state }) =>
      sessionId === null ||
      queryKey.at(-1) === sessionId ||
      (state.data as Cached)?.agents?.some((agent) => agent.sessionId === sessionId) === true,
  })
  // The objects posts name that live in that conversation, or are it (#6602).
  void client.invalidateQueries({
    queryKey: queryKeys.entityRefs(teamId),
    predicate: ({ queryKey, state }) =>
      sessionId === null ||
      queryKey.at(-1) === sessionId ||
      (state.data as { target?: { sessionId?: string } } | undefined)?.target?.sessionId ===
        sessionId,
  })
}

let listening = false

/** Follows a team's changes for as long as the app runs; any number of panes may ask. */
export function useAgentChanges(teamId: string) {
  const client = useQueryClient()

  useEffect(() => {
    if (!listening) {
      listening = true
      window.api.onAgentChanges((change) => applyChange(client, change))
    }
    void window.api.agentFollowChanges(teamId)
  }, [client, teamId])
}
