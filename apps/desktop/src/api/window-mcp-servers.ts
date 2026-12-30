import type { McpConnectionCheck, McpServerInput, TeamMcpServer } from '../types/mcp-servers'

export type WindowMcpServersApi = {
  atlasListMcpServers(teamId: string): Promise<TeamMcpServer[]>
  atlasGetMcpOAuthCallback(teamId: string): Promise<string | null>
  atlasCreateMcpServer(teamId: string, input: McpServerInput): Promise<TeamMcpServer>
  atlasUpdateMcpServer(
    teamId: string,
    serverId: string,
    input: Partial<McpServerInput>,
  ): Promise<TeamMcpServer>
  atlasTestMcpServer(teamId: string, serverId: string): Promise<McpConnectionCheck>
  atlasDeleteMcpServer(teamId: string, serverId: string): Promise<void>
  atlasStartMcpServerOAuth(
    teamId: string,
    serverId: string,
  ): Promise<{ authorizeUrl: string; state: string }>
  atlasDisconnectMcpServerOAuth(teamId: string, serverId: string): Promise<void>
}
