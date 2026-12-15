import { openConversation } from '../vault/conversation.ts'

import { callJson } from './http'

import type { ConversationsPage } from './types'

export type ConversationsScope = 'mine' | 'team' | 'shared'
export type ConversationsArchivedFilter = 'exclude' | 'only'
export type ConversationsSort = 'activity' | 'created' | 'archived'

export type ListConversationsOptions = {
  cursor?: string
  limit?: number
  // Defaults to 'mine' backend-side — the viewer's own chats in this team.
  scope?: ConversationsScope
  /** Narrow team scope to one member's conversations. */
  ownerId?: string
  search?: string
  // Omitted = archived conversations list too (history); 'exclude' = sidebar.
  archived?: ConversationsArchivedFilter
  sort?: ConversationsSort
  /** The Inbox: only conversations waiting on the owner's decision, trigger runs included. */
  pendingDecision?: boolean
  includeOnboarding?: boolean
  /** Channels instead of agent conversations; lists never mix the two. */
  kind?: 'channel'
}

/**
 * teamId leads and is required — the backend rejects a listing without one, so
 * a caller that can't name the team has no question to ask.
 */
export async function listConversations(
  teamId: string,
  options?: ListConversationsOptions,
): Promise<ConversationsPage> {
  const params = new URLSearchParams({ teamId })

  if (options?.cursor) params.set('cursor', options.cursor)
  if (options?.limit) params.set('limit', String(options.limit))
  if (options?.scope) params.set('scope', options.scope)
  if (options?.ownerId) params.set('ownerId', options.ownerId)
  if (options?.search) params.set('search', options.search)
  if (options?.archived) params.set('archived', options.archived)
  if (options?.sort) params.set('sort', options.sort)
  if (options?.pendingDecision) params.set('pendingDecision', 'true')
  if (options?.includeOnboarding) params.set('includeOnboarding', 'true')
  if (options?.kind) params.set('kind', options.kind)

  const route = `/agent/conversations?${String(params)}`

  const page = await callJson<ConversationsPage>('GET', route, undefined, 12_000)

  return {
    ...page,
    conversations: await Promise.all(
      page.conversations.map((c) => openConversation(c.teamId ?? teamId, c.sessionId, c)),
    ),
  }
}
