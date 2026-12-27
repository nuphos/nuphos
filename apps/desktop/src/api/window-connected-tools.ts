import type { ConnectedTool } from '../types/connected-tools.ts'

export type WindowConnectedToolsApi = {
  atlasListConnectedTools(): Promise<ConnectedTool[]>
  atlasDisconnectTool(id: string): Promise<void>
}
