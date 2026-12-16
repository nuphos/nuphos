import { PERSONAL_CREDENTIAL_PROVIDERS } from '../../../types/personal-credentials.ts'

import type { AgentCredentialSelection } from '../../../api'
import type { PersonalCredentialProvider } from '../../../types'

const isPersonalProvider = (id: unknown): id is PersonalCredentialProvider =>
  (PERSONAL_CREDENTIAL_PROVIDERS as readonly unknown[]).includes(id)

const HEX_OBJECT_ID = /^[a-f0-9]{24}$/i
const isMcpServerId = (id: unknown): id is string =>
  typeof id === 'string' && HEX_OBJECT_ID.test(id)

export function parseCredentialTargets(
  credentials: unknown,
  reason: string,
):
  | { providers: PersonalCredentialProvider[]; reason: string; personal: true }
  | { mcpServerIds: string[]; reason: string; personal: false }
  | null {
  if (!Array.isArray(credentials)) return null
  const own = [
    ...new Set(
      credentials.flatMap((ref: { provider?: unknown; id?: unknown }) =>
        ref.provider === 'personal' && isPersonalProvider(ref.id) ? [ref.id] : [],
      ),
    ),
  ]
  const mcpServerIds = [
    ...new Set(
      credentials.flatMap((ref: { provider?: unknown; id?: unknown }) =>
        ref.provider === 'mcp' && isMcpServerId(ref.id) ? [ref.id.toLowerCase()] : [],
      ),
    ),
  ]

  if (own.length > 0 && mcpServerIds.length > 0) return null
  if (own.length > 0) return { providers: own, reason, personal: true }

  return mcpServerIds.length > 0 ? { mcpServerIds, reason, personal: false } : null
}

export type CustomMcpRowStatus =
  'connected' | 'available' | 'expired' | 'connecting' | 'error' | 'idle'

/** Status of a custom OAuth MCP server row in the in-chat Sign-in card. */
export function customMcpConnectStatus(
  serverId: string,
  selected: AgentCredentialSelection,
  servers: readonly { id: string; authType?: string; oauthStatus?: string }[],
  phase: 'idle' | 'connecting' | 'error' = 'idle',
): CustomMcpRowStatus {
  const normalized = serverId.toLowerCase()
  const server = servers.find((item) => item.id.toLowerCase() === normalized)
  const isSelected =
    Boolean(selected.allCredentials) ||
    selected.mcpServerIds.some((id) => id.toLowerCase() === normalized)

  if (server?.oauthStatus === 'connected') {
    return isSelected ? 'connected' : 'available'
  }
  if (phase === 'connecting' || phase === 'error') return phase
  if (server?.oauthStatus === 'expired') return 'expired'

  return 'idle'
}
