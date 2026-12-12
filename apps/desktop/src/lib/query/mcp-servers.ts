import { queryOptions } from '@tanstack/react-query'

import { api } from '../../api.ts'

import { queryClient } from './client.ts'
import { queryKeys } from './keys.ts'

/** A team's custom remote MCP servers. Administrators only. */
export const mcpServersQuery = (teamId: string) =>
  queryOptions({
    queryKey: queryKeys.mcpServers(teamId),
    queryFn: () => api.atlasListMcpServers(teamId),
    staleTime: 0,
  })

/** After a write: the list, and the conversation connector menu that offers each server. */
export function refreshMcpServers(teamId: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.mcpServers(teamId) })
  void queryClient.invalidateQueries({ queryKey: queryKeys.credentialOptions(teamId) })
}

export async function deleteMcpServer(teamId: string, id: string) {
  await api.atlasDeleteMcpServer(teamId, id)
  refreshMcpServers(teamId)
}
