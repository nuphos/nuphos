import { db } from '@/lib/db'
import { blockedUrlReason, privateHostReason } from '@/lib/net/safe-outbound'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { Collection, ObjectId } from 'mongodb'

// Headers are secrets: a public URL is https, with no query or fragment.
// http is only for a private host when the deployment allows private hosts.
export function mcpServerUrlReason(raw: string): string | null {
  const blocked = blockedUrlReason(raw)

  if (blocked) return blocked
  const url = new URL(raw)

  if (url.search || url.hash) return 'URL must not contain a query or fragment'
  if (url.protocol === 'http:' && !privateHostReason(url)) return 'URL must be https://'

  return null
}

/** A remote MCP endpoint registered for one team. Header values are write-only. */
export type TeamMcpServer = {
  _id: ObjectId
  teamId: string
  name: string
  url: string
  /** Sent on later requests to this server; values are never returned by the API. */
  headers: { name: string; value: EncryptedSecret }[]
  createdBy: string
  createdAt: Date
  updatedAt: Date
}

export const teamMcpServers = (): Collection<TeamMcpServer> =>
  db().collection<TeamMcpServer>('team_mcp_servers')

/** Conservative identifier pattern so names stay safe for ACP/CLI tool namespacing. */
export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

// These names already identify the ACP servers Nuphos sends itself. Antigravity titles a
// call `mcp_<server>_<tool>`, so a name that extends one with `_` could title its tool
// exactly like one of ours, which the unattended rules trust (#5108).
const RESERVED_SERVER_NAME = /^nuphos-(credentials|tools)(_|$)/i

/** Whether a team server may not use this name: it is, or could pass for, a Nuphos server. */
export function reservedMcpServerName(name: string): boolean {
  return RESERVED_SERVER_NAME.test(name)
}

export async function setupTeamMcpServerIndexes(): Promise<void> {
  await teamMcpServers().createIndex({ teamId: 1, createdAt: 1 }, { name: 'team_mcp_servers_team' })
  await teamMcpServers().createIndex(
    { teamId: 1, name: 1 },
    {
      name: 'team_mcp_servers_team_name_unique',
      unique: true,
      collation: { locale: 'en', strength: 2 },
    },
  )
}
