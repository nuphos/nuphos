// An end-to-end encrypted team's pushes say only that something happened (nuphos/nuphos#7147).
// Push code takes `previews` as a dependency: false for such a team.
import { teamCapabilities } from '@/lib/team-encryption'

import { conversationTitle } from './turn-outcome'

import type { PushConversation } from './notification-identity'

/** Shown instead of an encrypted team's conversation titles and messages. */
export const HIDDEN_ALERT = { title: 'Nuphos', body: 'New activity' }

export const pushPreviews = async (teamId: string) => (await teamCapabilities(teamId)).pushPreviews

type PreviewDeps = { previews?: (teamId: string) => Promise<boolean> }

/** Whether a push must not name this team's conversations. */
export async function hidesPreviews(deps: PreviewDeps, teamId?: string | null): Promise<boolean> {
  return Boolean(teamId && deps.previews && !(await deps.previews(teamId)))
}

export async function pushTitle(
  deps: PreviewDeps,
  conversation: PushConversation,
): Promise<string> {
  return (await hidesPreviews(deps, conversation.teamId))
    ? HIDDEN_ALERT.title
    : conversationTitle(conversation)
}

/** A Live Activity row as a push may show it. */
export async function shownRow<Row extends { teamId: string; title: string }>(
  deps: PreviewDeps,
  row: Row,
): Promise<Row> {
  return (await hidesPreviews(deps, row.teamId)) ? { ...row, title: HIDDEN_ALERT.title } : row
}
