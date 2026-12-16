import { config } from '@/config'
import { monidUsage } from '@/lib/monid/ledger'

import { managedConnectorStatus } from './managed-connector-types'

import type {
  ManagedConnectorCredentialOption,
  ManagedConnectorView,
} from './managed-connector-types'

export * from './managed-connector-types'

export async function teamManagedConnectors(teamId: string): Promise<ManagedConnectorView[]> {
  if (!config.monid.apiKey) {
    return [{ id: 'monid', name: 'Monid', status: 'not_configured' }]
  }
  const usage = await monidUsage(teamId)

  return [
    {
      id: 'monid',
      name: 'Monid',
      status: managedConnectorStatus(true, usage),
      usage,
    },
  ]
}

export async function resolveManagedConnectorOptions(
  teamId: string | undefined,
): Promise<ManagedConnectorCredentialOption[]> {
  if (!teamId || !config.monid.apiKey) return []
  const connectors = await teamManagedConnectors(teamId)

  return connectors.flatMap((connector) =>
    (connector.status === 'included' || connector.status === 'exhausted') && connector.usage
      ? [
          {
            id: connector.id,
            label: connector.name,
            status: connector.status,
            includedUsd: connector.usage.includedUsd,
            spentUsd: connector.usage.spentUsd,
            heldUsd: connector.usage.heldUsd,
            resetsAt: connector.usage.resetsAt,
          },
        ]
      : [],
  )
}
