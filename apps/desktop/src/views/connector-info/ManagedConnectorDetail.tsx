import clsx from 'clsx'
import { useRef, useState } from 'react'

import { t } from '../../i18n'
import {
  formatManagedResetDate,
  formatManagedUsd,
  managedUsageBreakdown,
} from '../../lib/managedConnectorFormat'
import { usageTone } from '../../lib/runtimeQuota'
import { CATALOG } from '../addIntegrationCatalog'
import { QUOTA_FILL_CLASS } from '../settings/runtimePresentation'

import { ConnectorInfoHeader } from './ConnectorInfoPage'
import { GoogleMeetInfoView } from './GoogleMeetDetail'
import { McpServerEditorDialog } from './McpServerEditorDialog'
import { MonidOwnKeysSection } from './MonidOwnKeysSection'
import { MonidVaultBindDialog } from './MonidVaultBindDialog'
import { useEscapeToExit } from './useEscapeToExit'

import type {
  ManagedConnectorId,
  ManagedConnectorView,
  MonidIntegration,
  MonidManagedConnectorView,
  PersonalCredentialProvider,
} from '../../types'

export function ManagedConnectorInfoView({
  teamId,
  currentUserId,
  provider = 'monid',
  connector,
  ownIntegrations = [],
  onExit,
  onConnectionsChanged,
  onOpenPersonalConnector,
  onOpenSettingsSection,
}: {
  teamId: string
  currentUserId: string
  provider?: ManagedConnectorId
  connector?: ManagedConnectorView
  ownIntegrations?: MonidIntegration[]
  onExit?: () => void
  onConnectionsChanged: () => void
  onOpenPersonalConnector: (provider: PersonalCredentialProvider) => void
  onOpenSettingsSection?: (section: string) => void
}) {
  if (provider === 'google-meet') {
    return (
      <GoogleMeetInfoView
        teamId={teamId}
        connector={connector?.id === 'google-meet' ? connector : undefined}
        onExit={onExit}
        onOpenCalendarConnector={() => onOpenPersonalConnector('google-calendar')}
      />
    )
  }

  return (
    <MonidConnectorInfoView
      teamId={teamId}
      currentUserId={currentUserId}
      connector={connector?.id === 'monid' ? connector : undefined}
      ownIntegrations={ownIntegrations}
      onExit={onExit}
      onConnectionsChanged={onConnectionsChanged}
      onOpenSettingsSection={onOpenSettingsSection}
    />
  )
}

function MonidConnectorInfoView({
  teamId,
  currentUserId,
  connector,
  ownIntegrations = [],
  onExit,
  onConnectionsChanged,
  onOpenSettingsSection,
}: {
  teamId: string
  currentUserId: string
  connector?: MonidManagedConnectorView
  ownIntegrations?: MonidIntegration[]
  onExit?: () => void
  onConnectionsChanged: () => void
  onOpenSettingsSection?: (section: string) => void
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [mcpOpen, setMcpOpen] = useState(false)
  const [vaultBindOpen, setVaultBindOpen] = useState(false)

  useEscapeToExit(onExit, rootRef)
  const id = connector?.id ?? 'monid'
  const name = connector?.name ?? 'Monid'
  const catalogItem = CATALOG.flatMap((category) => category.items).find((item) => item.key === id)
  const neutral = t('Web search, scraping, and data enrichment endpoints.')
  const badge =
    connector && (connector.status === 'included' || connector.status === 'exhausted')
      ? t('Included')
      : undefined
  const description = badge ? (catalogItem?.description ?? neutral) : neutral

  return (
    <div
      ref={rootRef}
      data-connector-detail
      className="connector-quiet-focus flex-1 min-h-0 overflow-y-auto scrollbar-thin selectable"
    >
      <div className="w-full px-8 pb-8 pt-2">
        <ConnectorInfoHeader
          provider={id}
          providerLabel={name}
          description={description}
          badge={badge}
        />
        {connector && <ManagedConnectorDetail connector={connector} />}
        <MonidOwnKeysSection
          teamId={teamId}
          integrations={ownIntegrations}
          onConnectClick={() => setVaultBindOpen(true)}
          onAddCustomMcp={() => setMcpOpen(true)}
          onConnectionsChanged={onConnectionsChanged}
        />
      </div>
      <MonidVaultBindDialog
        open={vaultBindOpen}
        teamId={teamId}
        userId={currentUserId}
        onClose={() => setVaultBindOpen(false)}
        onConnected={onConnectionsChanged}
        onOpenSettingsSection={onOpenSettingsSection}
      />
      <McpServerEditorDialog
        teamId={teamId}
        target={mcpOpen ? 'new' : null}
        onClose={() => setMcpOpen(false)}
        onSaved={onConnectionsChanged}
      />
    </div>
  )
}

function ManagedConnectorDetail({ connector }: { connector: MonidManagedConnectorView }) {
  const { status, usage } = connector

  if ((status === 'included' || status === 'exhausted') && usage) {
    const { spentPct, heldPct, remainingUsd } = managedUsageBreakdown(usage)
    const usedText = formatManagedUsd(usage.spentUsd)
    const budgetText = formatManagedUsd(usage.includedUsd)
    const resetDate = formatManagedResetDate(usage.resetsAt)
    const exhausted = status === 'exhausted'
    const tone = exhausted ? 'exhausted' : usageTone(spentPct)

    return (
      <section className="mt-8 space-y-4">
        <div className="rounded-xl border border-line-control/70 bg-surface p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-[12.5px]">
            <span className="font-medium tabular-nums text-main">
              {t('{used} of {budget} used', { used: usedText, budget: budgetText })}
            </span>
            <span className="text-[12px] text-tertiary">
              {t('Resets {date} (UTC)', { date: resetDate })}
            </span>
          </div>

          <div
            role="progressbar"
            aria-valuenow={Math.round(spentPct + heldPct)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-2.5 flex h-1 w-full overflow-hidden rounded-full bg-surface-sunken"
          >
            {spentPct > 0 && (
              <div
                style={{ width: `${String(spentPct)}%` }}
                className={clsx(
                  'h-full transition-all',
                  tone === 'ok' ? 'bg-[rgb(var(--color-text-primary))]' : QUOTA_FILL_CLASS[tone],
                )}
              />
            )}
            {heldPct > 0 && (
              <div
                style={{ width: `${String(heldPct)}%` }}
                className="h-full bg-[rgb(var(--color-text-primary)/0.28)] transition-all"
              />
            )}
          </div>

          <dl className="mt-5 space-y-3 border-t border-line-control/55 pt-4">
            <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
              <dt className="text-[12px] leading-5 text-tertiary">{t('Status')}</dt>
              <dd className="flex items-center gap-1.5 text-[12.5px] leading-5 text-main">
                <span
                  className={clsx(
                    'h-1.5 w-1.5 flex-none rounded-full',
                    exhausted ? QUOTA_FILL_CLASS.exhausted : 'bg-success',
                  )}
                />
                {exhausted ? t('Monthly limit reached') : t('Included')}
              </dd>
            </div>
            <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
              <dt className="text-[12px] leading-5 text-tertiary">{t('Remaining')}</dt>
              <dd className="text-[12.5px] leading-5 tabular-nums text-main">
                {formatManagedUsd(remainingUsd)}
              </dd>
            </div>
            {usage.heldUsd > 0 && (
              <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
                <dt className="text-[12px] leading-5 text-tertiary">{t('Pending holds')}</dt>
                <dd className="text-[12.5px] leading-5 tabular-nums text-main">
                  {formatManagedUsd(usage.heldUsd)}
                </dd>
              </div>
            )}
            <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
              <dt className="text-[12px] leading-5 text-tertiary">{t('Access')}</dt>
              <dd className="text-[12.5px] leading-5 text-main">
                {t('Read-only · no API key needed')}
              </dd>
            </div>
          </dl>
        </div>

        {exhausted && (
          <p className="text-[12.5px] leading-relaxed text-secondary">
            {t('Your included usage is used up. It resets on {date} (UTC).', {
              date: resetDate,
            })}
          </p>
        )}
      </section>
    )
  }

  return (
    <section className="mt-8">
      <div className="rounded-xl border border-line-control/70 bg-surface p-5 text-[12.5px] leading-relaxed text-secondary">
        <p>
          {status === 'not_included'
            ? t(
                "Monid isn't part of your current plan. Connect your own Monid API key below to use Monid in conversations.",
              )
            : t(
                'Set MONID_API_KEY on your server for a shared team budget, or connect your own Monid API key below.',
              )}
        </p>
      </div>
    </section>
  )
}
