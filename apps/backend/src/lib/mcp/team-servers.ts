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

export type TeamMcpServerAuthType = 'headers' | 'oauth'

export type TeamMcpServerOAuthConfig = {
  /** Optional manual client ID when the upstream server does not support DCR. */
  clientId?: string
  /** Optional write-only encrypted client secret paired with a manual client ID. */
  encryptedClientSecret?: EncryptedSecret
  /** Optional scopes requested during browser sign-in. */
  scopes?: string[]
}

/** A remote MCP endpoint registered for one team. Header values and OAuth secrets are write-only. */
export type TeamMcpServer = {
  _id: ObjectId
  teamId: string
  name: string
  url: string
  /** Omitted on older documents; defaults to static `headers`. */
  authType?: TeamMcpServerAuthType
  /** Sent on later requests to a static-header server; values are never returned by the API. */
  headers: { name: string; value: EncryptedSecret }[]
  /** Optional OAuth 2.1 settings when `authType === 'oauth'`. */
  oauth?: TeamMcpServerOAuthConfig
  createdBy: string
  createdAt: Date
  updatedAt: Date
}

export function mcpServerAuthType(server: Pick<TeamMcpServer, 'authType'>): TeamMcpServerAuthType {
  return server.authType ?? 'headers'
}

export const teamMcpServers = (): Collection<TeamMcpServer> =>
  db().collection<TeamMcpServer>('team_mcp_servers')

/** Conservative identifier pattern so names stay safe for ACP/CLI tool namespacing. */
export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

// These names already identify the ACP servers Nuphos sends itself. Every runtime's MCP call
// is read as `mcp__<server>__<tool>`, so a name that extends one with `_` could make an id
// that starts like one of ours, which the unattended rules trust (#5108).
const RESERVED_SERVER_NAME = /^nuphos-(credentials|tools|desktop)(_|$)/i

/** Whether a team server may not use this name: it is, or could pass for, a Nuphos server. */
export function reservedMcpServerName(name: string): boolean {
  return RESERVED_SERVER_NAME.test(name)
}

// A runtime may join the server and tool names with `-` or `_`, or change one to the other, so
// a new server takes none of the names ours could be read as. One saved before keeps its name.
const OWN_SERVER_NAME = /^nuphos([-_]*(credentials|tools|desktop)([-_].*)?)?$/i

/** Whether a new or renamed team server may not take this name: ours could be read as it. */
export function ownMcpServerName(name: string): boolean {
  return OWN_SERVER_NAME.test(name)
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
