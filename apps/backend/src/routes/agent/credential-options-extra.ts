import { listAccessibleDevices } from '@/lib/agent/devices/box-access'
import { isDevicePresent } from '@/lib/agent/devices/presence'
import { isActiveTeamMember } from '@/lib/agent/devices/store'
import { getTeamMembership } from '@/lib/identity'
import { mcpServerAuthType, teamMcpServers } from '@/lib/mcp/team-servers'
import { customMcpOAuthStatuses } from '@/lib/personal-credentials/custom-mcp-oauth-store'

import type { AgentCredentialOptions } from './types'

// The user's own devices, in a team they belong to; no team means no devices.
// Offline ones are listed too, so a selection is what the user ticked, not what
// happened to be online when it was saved. Use checks `available`.
export async function resolveDeviceOptions(
  userId: string,
  teamId: string | undefined,
): Promise<AgentCredentialOptions['devices']> {
  if (!teamId || !(await isActiveTeamMember(userId, teamId))) return []
  const devices = await listAccessibleDevices(userId, teamId)

  return await Promise.all(
    devices.map(async (device) => ({
      deviceId: device.deviceId,
      label: device.label,
      platform: device.platform,
      available: device.allowLocalExec && (await isDevicePresent(device.userId, device.deviceId)),
      // A Box with a machine can be woken when it is offline; a person's computer cannot.
      ...(device.box ? { box: { ready: Boolean(device.box.sandboxId) } } : {}),
    })),
  )
}

// Team remote MCP servers carry admin-configured secrets and internal URLs:
// selection is restricted to team administrators, matching registration.
// Non-admins receive an empty list (never server URLs) and cannot select any.
export async function resolveMcpServerOptions(
  teamId: string | undefined,
  userId: string,
): Promise<NonNullable<AgentCredentialOptions['mcpServers']>> {
  if (!teamId) return []
  const membership = await getTeamMembership(userId, teamId)

  if (!membership) return []
  const isAdmin = membership.role === 'ADMINISTRATOR'
  const servers = (
    await teamMcpServers()
      .find(isAdmin ? { teamId } : { teamId, authType: 'oauth' }, {
        projection: { _id: 1, name: 1, url: 1, authType: 1 },
      })
      .sort({ createdAt: 1 })
      .toArray()
  ).filter((server) => isAdmin || mcpServerAuthType(server) === 'oauth')
  const oauthServers = servers
    .filter((server) => mcpServerAuthType(server) === 'oauth')
    .map((server) => ({ id: server._id.toHexString(), url: server.url }))
  const statuses = await customMcpOAuthStatuses(userId, teamId, oauthServers)

  return servers.map((server) => {
    const id = server._id.toHexString()
    const isOAuth = mcpServerAuthType(server) === 'oauth'

    return {
      id,
      name: server.name,
      url: server.url,
      ...(isOAuth
        ? { authType: 'oauth' as const, oauthStatus: statuses.get(id) ?? 'not_signed_in' }
        : {}),
    }
  })
}
