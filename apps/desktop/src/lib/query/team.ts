import { queryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryKeys } from './keys.ts'

import type { TeamMember } from '../../types/team.ts'

type ReadMembers = (teamId: string, includeRemoved?: boolean) => Promise<TeamMember[]>

/** A team's members, read once for every view showing them. */
export const teamMembersQuery = (
  teamId: string,
  read: ReadMembers = (id, removed) => api.atlasListTeamMembers(id, removed),
) =>
  queryOptions({
    queryKey: queryKeys.teamMembers(teamId),
    queryFn: () => read(teamId),
    staleTime: 60_000,
  })

/** The members and the people who left, for lines that name who did something long ago. */
export const teamRosterQuery = (
  teamId: string,
  read: ReadMembers = (id, removed) => api.atlasListTeamMembers(id, removed),
) =>
  queryOptions({
    queryKey: queryKeys.teamMembersWithRemoved(teamId),
    queryFn: () => read(teamId, true),
    staleTime: 60_000,
  })

/** Every computer in the team, which only its administrators may read. */
export const teamComputersQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.teamComputers(teamId),
    queryFn: () => api.teamComputers(teamId),
  })

/** The people in one chat, e.g. a channel's, which its `@` menu offers alone. */
export const participantsQuery = (teamId: string, sessionId: string) =>
  queryOptions({
    queryKey: queryKeys.participants(teamId, sessionId),
    queryFn: () => api.agentGetConversationParticipants(sessionId, teamId),
    staleTime: 60_000,
  })

/** The team's people with their public Bots, and the viewer's own: who a chat can bring in (#5683). */
export const teamDirectoryQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.teamDirectory(teamId),
    queryFn: async () => (await api.agentGetTeamDirectory(teamId)).members,
    staleTime: 30_000,
  })

/** The Boards pinned to a Bot's details, for everyone who can open the Bot. */
export const botPinnedBoardsQuery = (teamId: string, botId: string) =>
  queryOptions({
    queryKey: queryKeys.botPinnedBoards(teamId, botId),
    queryFn: async () => (await api.agentListBotPinnedBoards(botId, teamId)).boards,
    staleTime: 30_000,
  })

const GUEST_CHATS_POLL_MS = 5_000

/** The chats teammates brought a Bot into without its owner: only the owner may read them. */
export const botGuestChatsQuery = (teamId: string, botId: string) =>
  queryOptions({
    queryKey: queryKeys.botGuestChats(teamId, botId),
    queryFn: async () => (await api.agentListBotGuestChats(botId, teamId)).chats,
    // Other Bots talk on their own; poll so new chats and replies show without reopening.
    refetchInterval: GUEST_CHATS_POLL_MS,
  })

/** What a Bot saw of one such chat, read-only. */
export const botGuestChatQuery = (teamId: string, botId: string, chatId: string) =>
  queryOptions({
    queryKey: queryKeys.botGuestChat(teamId, botId, chatId),
    queryFn: async () => (await api.agentReadBotGuestChat(botId, chatId, teamId)).messages,
    refetchInterval: GUEST_CHATS_POLL_MS,
  })
