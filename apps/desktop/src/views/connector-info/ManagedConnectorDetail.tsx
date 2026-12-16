import clsx from 'clsx'
import { useState } from 'react'

import { t } from '../../i18n'
import {
  formatManagedResetDate,
  formatManagedUsd,
  managedUsageBreakdown,
} from '../../lib/managedConnectorFormat'
import { CATALOG } from '../addIntegrationCatalog'

import { ConnectorInfoHeader } from './ConnectorInfoPage'
import { McpServerEditorDialog } from './McpServerEditorDialog'

import type { ManagedConnectorView } from '../../types'
import type { RefObject } from 'react'

export function ManagedConnectorInfoView({
  teamId,
  connector,
  rootRef,
  onConnectionsChanged,
}: {
  teamId: string
  connector?: ManagedConnectorView
  rootRef?: RefObject<HTMLDivElement | null>
  onConnectionsChanged: () => void
}) {
  const [mcpOpen, setMcpOpen] = useState(false)
  const entry: ManagedConnectorView = connector ?? {
    id: 'monid',
    name: 'Monid',
    status: 'not_configured',
  }
  const catalogItem = CATALOG.flatMap((category) => category.items).find(
    (item) => item.key === entry.id,
  )
  const description =
    entry.status === 'included' || entry.status === 'exhausted'
      ? (catalogItem?.description ?? t('Web search, scraping, and data enrichment endpoints.'))
      : t('Web search, scraping, and data enrichment endpoints.')
  const badge =
    entry.status === 'included' || entry.status === 'exhausted' ? t('Included') : undefined

  return (
    <div
      ref={rootRef}
      data-connector-detail
      className="connector-quiet-focus flex-1 min-h-0 overflow-y-auto scrollbar-thin selectable"
    >
      <div className="w-full px-8 pb-8 pt-2">
        <ConnectorInfoHeader
          provider={entry.id}
          providerLabel={entry.name}
          description={description}
          badge={badge}
        />
        <ManagedConnectorDetail connector={entry} onAddCustomMcp={() => setMcpOpen(true)} />
      </div>
      <McpServerEditorDialog
        teamId={teamId}
        target={mcpOpen ? 'new' : null}
        onClose={() => setMcpOpen(false)}
        onSaved={onConnectionsChanged}
      />
    </div>
  )
}

function ManagedConnectorDetail({
  connector,
  onAddCustomMcp,
}: {
  connector: ManagedConnectorView
  onAddCustomMcp: () => void
}) {
  const { status, usage } = connector

  if ((status === 'included' || status === 'exhausted') && usage) {
    const { spentPct, heldPct, remainingUsd } = managedUsageBreakdown(usage)
    const usedText = formatManagedUsd(usage.spentUsd)
    const budgetText = formatManagedUsd(usage.includedUsd)
    const resetDate = formatManagedResetDate(usage.resetsAt)
    const exhausted = status === 'exhausted'

    return (
      <section className="mt-8 space-y-5">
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
                  exhausted ? 'bg-warning' : 'bg-[rgb(var(--color-text-primary))]',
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
                    exhausted ? 'bg-warning' : 'bg-success',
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
          <div className="space-y-1.5 text-[12.5px] leading-relaxed text-secondary">
            <p>
              {t('Your included usage is used up. It resets on {date} (UTC).', {
                date: resetDate,
              })}
            </p>
            <button
              type="button"
              onClick={onAddCustomMcp}
              className="text-left text-main underline underline-offset-2 transition-opacity hover:opacity-80"
            >
              {t('Or connect your own Monid API key with a custom MCP server.')}
            </button>
          </div>
        )}
      </section>
    )
  }

  return (
    <section className="mt-8">
      <div className="space-y-3 rounded-xl border border-line-control/70 bg-surface p-5 text-[12.5px] leading-relaxed text-secondary">
        <p>
          {status === 'not_included'
            ? t(
                "Monid isn't part of your current plan. You can still connect your own Monid API key with a custom MCP server.",
              )
            : t(
                'Set MONID_API_KEY on your server to enable this connector, or add your own key with a custom MCP server.',
              )}
        </p>
        <div>
          <button
            type="button"
            onClick={onAddCustomMcp}
            className="inline-flex h-8 items-center rounded-lg border border-line-control/70 bg-surface px-3 text-[12.5px] font-medium text-main transition-colors hover:bg-state-hover"
          >
            {t('Add custom MCP server')}
          </button>
        </div>
      </div>
    </section>
  )
}
