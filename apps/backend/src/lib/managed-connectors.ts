import { config } from '@/config'
import { meetingUsage } from '@/lib/meetings/usage'
import { monidUsage } from '@/lib/monid/ledger'

import { managedConnectorStatus, meetingConnectorStatus } from './managed-connector-types'

import type {
  GoogleMeetManagedConnectorView,
  ManagedConnectorCredentialOption,
  ManagedConnectorView,
  MonidManagedConnectorView,
} from './managed-connector-types'

export * from './managed-connector-types'

async function monidManagedConnector(teamId: string): Promise<MonidManagedConnectorView> {
  if (!config.monid.apiKey) {
    return { id: 'monid', name: 'Monid', status: 'not_configured' }
  }
  const usage = await monidUsage(teamId)

  return {
    id: 'monid',
    name: 'Monid',
    status: managedConnectorStatus(true, usage),
    usage,
  }
}

async function googleMeetManagedConnector(teamId: string): Promise<GoogleMeetManagedConnectorView> {
  if (!config.meetings.recall) {
    return { id: 'google-meet', name: 'Google Meet', status: 'not_configured' }
  }
  const usage = await meetingUsage(teamId)

  return {
    id: 'google-meet',
    name: 'Google Meet',
    status: meetingConnectorStatus(true, usage),
    meetingUsage: usage,
  }
}

export async function teamManagedConnectors(teamId: string): Promise<ManagedConnectorView[]> {
  return Promise.all([monidManagedConnector(teamId), googleMeetManagedConnector(teamId)])
}

export async function resolveManagedConnectorOptions(
  teamId: string | undefined,
): Promise<ManagedConnectorCredentialOption[]> {
  if (!teamId || !config.monid.apiKey) return []
  const monid = await monidManagedConnector(teamId)

  if ((monid.status !== 'included' && monid.status !== 'exhausted') || !monid.usage) return []

  return [
    {
      id: monid.id,
      label: monid.name,
      status: monid.status,
      includedUsd: monid.usage.includedUsd,
      spentUsd: monid.usage.spentUsd,
      heldUsd: monid.usage.heldUsd,
      resetsAt: monid.usage.resetsAt,
    },
  ]
}
