import { ipcRenderer } from 'electron'

import type { McpServerInput } from '../../src/types/mcp-servers'

export const mcpServersApi = {
  atlasListMcpServers: (teamId: string) => ipcRenderer.invoke('atlas:listMcpServers', teamId),
  atlasGetMcpOAuthCallback: (teamId: string) =>
    ipcRenderer.invoke('atlas:getMcpOAuthCallback', teamId),
  atlasCreateMcpServer: (teamId: string, input: McpServerInput) =>
    ipcRenderer.invoke('atlas:createMcpServer', teamId, input),
  atlasUpdateMcpServer: (teamId: string, serverId: string, input: Partial<McpServerInput>) =>
    ipcRenderer.invoke('atlas:updateMcpServer', teamId, serverId, input),
  atlasTestMcpServer: (teamId: string, serverId: string) =>
    ipcRenderer.invoke('atlas:testMcpServer', teamId, serverId),
  atlasDeleteMcpServer: (teamId: string, serverId: string) =>
    ipcRenderer.invoke('atlas:deleteMcpServer', teamId, serverId),
  atlasStartMcpServerOAuth: (teamId: string, serverId: string) =>
    ipcRenderer.invoke('atlas:startMcpServerOAuth', teamId, serverId),
  atlasDisconnectMcpServerOAuth: (teamId: string, serverId: string) =>
    ipcRenderer.invoke('atlas:disconnectMcpServerOAuth', teamId, serverId),
}
