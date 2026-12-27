/** Managed connectors selectable inside a conversation's Credentials picker. */
export const MANAGED_CONNECTOR_IDS = ['monid'] as const
export type ManagedConnectorId = (typeof MANAGED_CONNECTOR_IDS)[number]

/** Every managed connector surfaced in the team Connectors catalog. */
export const TEAM_MANAGED_CONNECTOR_IDS = ['monid', 'google-meet'] as const
export type TeamManagedConnectorId = (typeof TEAM_MANAGED_CONNECTOR_IDS)[number]

export type ManagedConnectorStatus = 'included' | 'exhausted' | 'not_included' | 'not_configured'

export type ManagedConnectorUsage = {
  period: string
  includedUsd: number
  spentUsd: number
  heldUsd: number
  resetsAt: string
}

export type MeetingMinutesUsage = {
  period: string
  usedMinutes: number
  /** Present when a monthly cap (> 0) is configured; omitted when uncapped. */
  includedMinutes?: number
  resetsAt: string
}

export type MonidManagedConnectorView = {
  id: 'monid'
  name: string
  status: ManagedConnectorStatus
  usage?: ManagedConnectorUsage
}

export type GoogleMeetManagedConnectorView = {
  id: 'google-meet'
  name: string
  status: ManagedConnectorStatus
  meetingUsage?: MeetingMinutesUsage
}

export type ManagedConnectorView = MonidManagedConnectorView | GoogleMeetManagedConnectorView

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

export function meetingConnectorStatus(
  configured: boolean,
  usage?: MeetingMinutesUsage,
): ManagedConnectorStatus {
  if (!configured || !usage) return 'not_configured'
  if (
    usage.includedMinutes !== undefined &&
    usage.includedMinutes > 0 &&
    usage.usedMinutes >= usage.includedMinutes
  ) {
    return 'exhausted'
  }

  return 'included'
}
