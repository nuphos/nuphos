// An end-to-end encrypted team's pushes say only that something happened (nuphos/nuphos#7147).
// Push code takes `previews` as a dependency: false for such a team.
import { teamCapabilities } from '@/lib/team-encryption'

import { conversationTitle } from './turn-outcome'

import type { PushConversation } from './notification-identity'

/** Shown instead of an encrypted team's conversation titles and messages. */
export const HIDDEN_ALERT = { title: 'Nuphos', body: 'New activity' }

export const pushPreviews = async (teamId: string) => (await teamCapabilities(teamId)).pushPreviews

export async function pushTitle(
  deps: { previews?: (teamId: string) => Promise<boolean> },
  conversation: PushConversation,
): Promise<string> {
  const { teamId } = conversation

  return teamId && deps.previews && !(await deps.previews(teamId))
    ? HIDDEN_ALERT.title
    : conversationTitle(conversation)
}
