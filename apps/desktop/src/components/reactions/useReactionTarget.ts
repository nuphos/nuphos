import { useMemo } from 'react'

import { useCurrentUser } from '../../hooks/useCurrentUser'

import type { ReactionTarget } from './reactionStore'

/** Where the signed-in viewer reacts, or undefined where they may not (the backend agrees). */
export function useReactionTarget(
  teamId: string | undefined,
  sessionId: string | undefined,
  canReact: boolean,
): ReactionTarget | undefined {
  const user = useCurrentUser()

  return useMemo(
    () =>
      canReact && teamId && sessionId && user
        ? { teamId, sessionId, viewer: { type: 'user', id: user.id, name: user.name } }
        : undefined,
    [canReact, teamId, sessionId, user],
  )
}
