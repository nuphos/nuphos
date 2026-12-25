import { queryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryClient } from './client.ts'
import { queryKeys } from './keys.ts'

import type { TeamMcpServer } from '../../types/mcp-servers'

/** A team's custom remote MCP servers (admins see all; members see browser sign-in servers). */
export const mcpServersQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.mcpServers(teamId),
    queryFn: () => api.atlasListMcpServers(teamId),
    staleTime: 0,
  })

/** The redirect URL to allow at a sign-in provider, or null without browser sign-in here. A backend
 *  that predates the route answers 404, which asking again does not change. */
export const mcpOAuthCallbackQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.mcpOAuthCallback(teamId),
    queryFn: () => api.atlasGetMcpOAuthCallback(teamId),
    retry: false,
  })

/** One check per save: the answer is about what was just stored, so it is never reused. */
export const mcpConnectionCheckQuery = (teamId: string, server: TeamMcpServer | null) =>
  queryOptions({
    queryKey: queryKeys.mcpConnectionCheck(teamId, server?.id ?? '', server?.updatedAt ?? ''),
    queryFn: () => api.atlasTestMcpServer(teamId, server?.id ?? ''),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  })

/** Through the cache, so a page that loaded the list and its Edit action read the same servers. */
export const fetchMcpServers = (teamId: string) => queryClient.fetchQuery(mcpServersQuery(teamId))

/** After a write: the list, and the conversation connector menu that offers each server. */
export function refreshMcpServers(teamId: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers(teamId) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.credentialOptions(teamId) })
}

export async function deleteMcpServer(teamId: string, id: string) {
  await api.atlasDeleteMcpServer(teamId, id)
  refreshMcpServers(teamId)
}

export async function disconnectMcpServerOAuth(teamId: string, id: string) {
  await api.atlasDisconnectMcpServerOAuth(teamId, id)
  refreshMcpServers(teamId)
}
