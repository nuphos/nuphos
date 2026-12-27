import { call } from './client'

import type { ConnectedTool } from '../../src/types/team'

// The AI tools the signed-in member connected over MCP. Only a sign-in session
// may call these, as for sessions.ts.
export async function listConnectedTools(): Promise<ConnectedTool[]> {
  const res = await call<{ connections: ConnectedTool[] }>('GET', '/auth/mcp-connections')

  return res.connections
}

export async function disconnectTool(id: string): Promise<void> {
  await call('DELETE', `/auth/mcp-connections/${encodeURIComponent(id)}`, undefined, {
    retry: false,
  })
}
