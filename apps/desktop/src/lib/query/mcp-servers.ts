import { queryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryClient } from './client.ts'
import { queryKeys } from './keys.ts'

/** A team's custom remote MCP servers (admins see all; members see browser sign-in servers). */
export const mcpServersQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.mcpServers(teamId),
    queryFn: () => api.atlasListMcpServers(teamId),
    staleTime: 0,
  })

/** Through the cache, so a page that loaded the list and its Edit action read the same servers. */
export const fetchMcpServers = (teamId: string) => queryClient.fetchQuery(mcpServersQuery(teamId))

/** After a write: the list, and the conversation connector menu that offers each server. */
export function refreshMcpServers(teamId: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers(teamId) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.credentialOptions(teamId) })
}

/** After a deep link without a known team id: refresh every team's MCP list and credential options. */
export function refreshAllMcpServers() {
  void queryClient.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey

      return (
        Array.isArray(key) &&
        key[0] === 'team' &&
        (key[2] === 'mcp-servers' || key[2] === 'credential-options')
      )
    },
  })
}

export async function deleteMcpServer(teamId: string, id: string) {
  await api.atlasDeleteMcpServer(teamId, id)
  refreshMcpServers(teamId)
}

export async function disconnectMcpServerOAuth(teamId: string, id: string) {
  await api.atlasDisconnectMcpServerOAuth(teamId, id)
  refreshMcpServers(teamId)
}
