export const MANAGED_CONNECTOR_IDS = ['monid'] as const
export type ManagedConnectorId = (typeof MANAGED_CONNECTOR_IDS)[number]

export type ManagedConnectorStatus = 'included' | 'exhausted' | 'not_included' | 'not_configured'

export type ManagedConnectorUsage = {
  period: string
  includedUsd: number
  spentUsd: number
  heldUsd: number
  resetsAt: string
}

export type ManagedConnectorView = {
  id: ManagedConnectorId
  name: string
  status: ManagedConnectorStatus
  usage?: ManagedConnectorUsage
}

export type ManagedConnectorCredentialOption = {
  id: ManagedConnectorId
  label: string
  status: 'included' | 'exhausted'
  includedUsd: number
  spentUsd: number
  heldUsd: number
  resetsAt: string
}

export function isManagedConnectorId(value: unknown): value is ManagedConnectorId {
  return typeof value === 'string' && (MANAGED_CONNECTOR_IDS as readonly string[]).includes(value)
}

export function managedConnectorStatus(
  configured: boolean,
  usage?: ManagedConnectorUsage,
): ManagedConnectorStatus {
  if (!configured || !usage) return 'not_configured'
  if (usage.includedUsd <= 0) return 'not_included'
  if (usage.spentUsd + usage.heldUsd >= usage.includedUsd) return 'exhausted'

  return 'included'
}
