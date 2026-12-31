import type { McpServerInput } from '../types/mcp-servers'

export const mcpServersApi = {
  atlasListMcpServers: (teamId: string) => window.api.atlasListMcpServers(teamId),
  atlasGetMcpOAuthCallback: (teamId: string) => window.api.atlasGetMcpOAuthCallback(teamId),
  atlasCreateMcpServer: (teamId: string, input: McpServerInput) =>
    window.api.atlasCreateMcpServer(teamId, input),
  atlasUpdateMcpServer: (teamId: string, serverId: string, input: Partial<McpServerInput>) =>
    window.api.atlasUpdateMcpServer(teamId, serverId, input),
  atlasTestMcpServer: (teamId: string, serverId: string) =>
    window.api.atlasTestMcpServer(teamId, serverId),
  atlasDeleteMcpServer: (teamId: string, serverId: string) =>
    window.api.atlasDeleteMcpServer(teamId, serverId),
  atlasStartMcpServerOAuth: (teamId: string, serverId: string) =>
    window.api.atlasStartMcpServerOAuth(teamId, serverId),
  atlasDisconnectMcpServerOAuth: (teamId: string, serverId: string) =>
    window.api.atlasDisconnectMcpServerOAuth(teamId, serverId),
}
