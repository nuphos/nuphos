import * as atlas from '../atlas/mcp-servers'

import type { McpServerInput } from '../../src/types/mcp-servers'

export const mcpServersChannels = {
  'atlas:listMcpServers': (_e: unknown, teamId: string) => atlas.listMcpServers(teamId),
  'atlas:getMcpOAuthCallback': (_e: unknown, teamId: string) => atlas.getMcpOAuthCallback(teamId),
  'atlas:createMcpServer': (_e: unknown, teamId: string, input: McpServerInput) =>
    atlas.createMcpServer(teamId, input),
  'atlas:updateMcpServer': (
    _e: unknown,
    teamId: string,
    serverId: string,
    input: Partial<McpServerInput>,
  ) => atlas.updateMcpServer(teamId, serverId, input),
  'atlas:testMcpServer': (_e: unknown, teamId: string, serverId: string) =>
    atlas.testMcpServer(teamId, serverId),
  'atlas:deleteMcpServer': (_e: unknown, teamId: string, serverId: string) =>
    atlas.deleteMcpServer(teamId, serverId),
  'atlas:startMcpServerOAuth': (_e: unknown, teamId: string, serverId: string) =>
    atlas.startMcpServerOAuth(teamId, serverId),
  'atlas:disconnectMcpServerOAuth': (_e: unknown, teamId: string, serverId: string) =>
    atlas.disconnectMcpServerOAuth(teamId, serverId),
}
