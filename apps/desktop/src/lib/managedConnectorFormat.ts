import { t } from '../i18n/index.ts'

import type {
  ManagedConnectorUsage,
  ManagedConnectorView,
  MeetingMinutesUsage,
} from '../types/app-misc.ts'

export function formatManagedUsd(amount: number, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.max(0, amount))
}

export function formatManagedMinutes(minutes: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
    Math.max(0, Math.round(minutes)),
  )
}

export function formatManagedResetDate(iso: string, locale?: string): string {
  const date = new Date(iso)

  if (Number.isNaN(date.getTime())) return iso.slice(0, 10)

  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

export function managedUsageBreakdown(usage: ManagedConnectorUsage): {
  spentPct: number
  heldPct: number
  remainingUsd: number
} {
  const budget = Math.max(0, usage.includedUsd)
  const spent = Math.max(0, usage.spentUsd)
  const held = Math.max(0, usage.heldUsd)
  const remainingUsd = Math.max(0, budget - spent - held)

  if (budget <= 0) return { spentPct: 0, heldPct: 0, remainingUsd: 0 }
  const spentPct = Math.min(100, (spent / budget) * 100)
  const heldPct = Math.min(Math.max(0, 100 - spentPct), (held / budget) * 100)

  return { spentPct, heldPct, remainingUsd }
}

export function meetingUsageBreakdown(usage: MeetingMinutesUsage): {
  capped: boolean
  usedPct: number
  remainingMinutes: number
} {
  const budget = usage.includedMinutes && usage.includedMinutes > 0 ? usage.includedMinutes : 0
  const used = Math.max(0, usage.usedMinutes)

  if (budget <= 0) return { capped: false, usedPct: 0, remainingMinutes: 0 }

  return {
    capped: true,
    usedPct: Math.min(100, (used / budget) * 100),
    remainingMinutes: Math.max(0, budget - used),
  }
}

export type ManagedCatalogSummary = {
  text: string
  attention: boolean
  limitReached?: boolean
  /** Why it needs attention, for where `text` is not shown. */
  reason?: string
  pill: string
}

export function managedCatalogSummary(
  connector: ManagedConnectorView | undefined,
  locale?: string,
): ManagedCatalogSummary | null {
  if (!connector) return null
  if (connector.id === 'google-meet') {
    const usage = connector.meetingUsage

    if (!usage) return null
    if (connector.status === 'included') {
      const used = formatManagedMinutes(usage.usedMinutes, locale)
      const text =
        usage.includedMinutes && usage.includedMinutes > 0
          ? t('No API key needed · {used} of {budget} min used', {
              used,
              budget: formatManagedMinutes(usage.includedMinutes, locale),
            })
          : t('No API key needed · {used} min used this month', { used })

      return { text, attention: false, pill: t('Included') }
    }
    if (connector.status === 'exhausted') {
      return {
        text: t('Monthly limit reached · Resets {date}', {
          date: formatManagedResetDate(usage.resetsAt, locale),
        }),
        attention: true,
        limitReached: true,
        reason: t('Monthly limit reached'),
        pill: t('Included'),
      }
    }

    return null
  }
  if (!connector.usage) return null
  if (connector.status === 'included') {
    return {
      text: t('No API key needed · {used} of {budget} used', {
        used: formatManagedUsd(connector.usage.spentUsd, locale),
        budget: formatManagedUsd(connector.usage.includedUsd, locale),
      }),
      attention: false,
      pill: t('Included'),
    }
  }
  if (connector.status === 'exhausted') {
    return {
      text: t('Monthly limit reached · Resets {date}', {
        date: formatManagedResetDate(connector.usage.resetsAt, locale),
      }),
      attention: true,
      limitReached: true,
      reason: t('Monthly limit reached'),
      pill: t('Included'),
    }
  }

  return null
}

export function managedPickerSublabel(
  connector: { status: 'included' | 'exhausted'; spentUsd: number; includedUsd: number },
  locale?: string,
): string {
  if (connector.status === 'exhausted') return t('Included · Limit reached')

  return t('Included · {used} / {budget}', {
    used: formatManagedUsd(connector.spentUsd, locale),
    budget: formatManagedUsd(connector.includedUsd, locale),
  })
}

export function findManagedConnector(
  connectors: readonly ManagedConnectorView[],
  key: string,
): ManagedConnectorView | null {
  if (key === 'monid') {
    return (
      connectors.find((entry) => entry.id === 'monid') ?? {
        id: 'monid',
        name: 'Monid',
        status: 'not_configured',
      }
    )
  }
  if (key === 'google-meet') {
    return (
      connectors.find((entry) => entry.id === 'google-meet') ?? {
        id: 'google-meet',
        name: 'Google Meet',
        status: 'not_configured',
      }
    )
  }

  return null
}

export function managedCatalogProps(
  connectors: readonly ManagedConnectorView[],
  key: string,
  onOpen: () => void,
  installed: readonly { key: string; account: string }[] = [],
) {
  const found = findManagedConnector(connectors, key)

  if (!found) return null
  const summary = managedCatalogSummary(found)
  const own = installed.filter((row) => !row.key.startsWith('managed:'))

  if (found.id === 'monid' && own.length > 0) {
    const ownText =
      own.length === 1
        ? t('{label} · Vault', { label: own[0].account })
        : t('{n} Vault keys', { n: own.length })

    return {
      badge: summary?.pill,
      connectedSummary: {
        text:
          found.status === 'included' && found.usage
            ? `${ownText} · ${formatManagedUsd(found.usage.spentUsd)} / ${formatManagedUsd(found.usage.includedUsd)}`
            : ownText,
        attention: false,
      },
      sharingSummary: undefined,
      onActivate: onOpen,
    }
  }

  return {
    badge: summary?.pill,
    connectedSummary: summary,
    sharingSummary: undefined,
    onActivate: onOpen,
  }
}

export function suggestVaultItemName(label: string): string {
  const parts = label
    .trim()
    .toLowerCase()
    .match(/[a-z0-9]+/g)
  const slug = parts ? parts.join('-') : ''

  return slug ? `monid-${slug}`.slice(0, 128) : 'monid-api-key'
}
