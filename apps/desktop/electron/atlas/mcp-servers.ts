import { call } from './client'

import type { McpConnectionCheck, McpServerInput, TeamMcpServer } from '../../src/types/mcp-servers'

function path(teamId: string, serverId?: string): string {
  const base = `/teams/${encodeURIComponent(teamId)}/mcp-servers`

  return serverId ? `${base}/${encodeURIComponent(serverId)}` : base
}

export async function listMcpServers(teamId: string): Promise<TeamMcpServer[]> {
  const res = await call<{ mcpServers: TeamMcpServer[] }>('GET', path(teamId))

  return res.mcpServers
}

/** The redirect URL a sign-in provider has to accept, or null without a public HTTPS backend. */
export async function getMcpOAuthCallback(teamId: string): Promise<string | null> {
  const res = await call<{ redirectUri: string | null }>('GET', `${path(teamId)}/oauth-callback`)

  return res.redirectUri
}

export async function createMcpServer(
  teamId: string,
  input: McpServerInput,
): Promise<TeamMcpServer> {
  const res = await call<{ mcpServer: TeamMcpServer }>('POST', path(teamId), input, {
    retry: false,
  })

  return res.mcpServer
}

export async function updateMcpServer(
  teamId: string,
  serverId: string,
  input: Partial<McpServerInput>,
): Promise<TeamMcpServer> {
  const res = await call<{ mcpServer: TeamMcpServer }>('PATCH', path(teamId, serverId), input, {
    retry: false,
  })

  return res.mcpServer
}

/** Tries a static-header server with its stored headers. */
export function testMcpServer(teamId: string, serverId: string): Promise<McpConnectionCheck> {
  return call('POST', `${path(teamId, serverId)}/test`, undefined, { retry: false })
}

export async function deleteMcpServer(teamId: string, serverId: string): Promise<void> {
  await call('DELETE', path(teamId, serverId), undefined, { retry: false })
}

export function startMcpServerOAuth(
  teamId: string,
  serverId: string,
): Promise<{ authorizeUrl: string; state: string }> {
  return call('POST', `${path(teamId, serverId)}/oauth/start`, undefined, { retry: false })
}

export async function disconnectMcpServerOAuth(teamId: string, serverId: string): Promise<void> {
  await call('DELETE', `${path(teamId, serverId)}/oauth`, undefined, { retry: false })
}
