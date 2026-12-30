import { ChevronRight } from 'lucide-react'
import clsx from 'clsx'

import { Tooltip } from '../../components/ui/tooltip'
import { t } from '../../i18n'

import { CatalogLogo } from './catalog-logo'
import { CONNECTOR_HOVER } from './connector-actions'
import { OverflowMarquee } from './overflow-marquee'

import type { IntegrationPlatformRow } from './team-home-bind'
import type { AddIntegrationKey, CatalogItem } from '../addIntegrationCatalog'

export type ConnectedSummary = {
  text: string
  attention: boolean
  limitReached?: boolean
  /** Why it needs attention: the row may show who shares it instead of `text`. */
  reason?: string
}

/** One catalog row. The whole row opens the connector: its detail view once connected, the add flow before. */
export function CatalogConnector({
  item,
  installed,
  connectedSummary,
  sharingSummary,
  badge,
  onAdd,
  onOpen,
  onActivate,
}: {
  onActivate?: () => void
  item: CatalogItem
  installed: IntegrationPlatformRow[]
  connectedSummary: ConnectedSummary | null
  sharingSummary?: string
  badge?: string
  onAdd: (key: AddIntegrationKey) => void
  onOpen: (rows: IntegrationPlatformRow[]) => void
}) {
  const connected = installed.length > 0 || connectedSummary !== null
  const reason = connectedSummary?.attention ? connectedSummary.reason : undefined
  const says = sharingSummary ?? connectedSummary?.text ?? ''
  const open = () => {
    if (onActivate) onActivate()
    else if (connected) onOpen(installed)
    else onAdd(item.key)
  }

  return (
    <div
      onClick={open}
      className={clsx(
        'group flex min-w-0 items-center gap-3 rounded-lg px-2 py-2.5',
        CONNECTOR_HOVER,
      )}
    >
      <button
        type="button"
        aria-label={
          reason
            ? t('Open {name}, {detail}', { name: item.name, detail: reason })
            : connected
              ? t('Open {name}', { name: item.name })
              : t('Add {name}', { name: item.name })
        }
        className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:shadow-none focus-visible:!outline-none"
      >
        <span className="flex h-9 w-9 flex-none items-center justify-center rounded-lg border border-line-control/55 bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <CatalogLogo provider={item.key} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13.5px] font-medium text-main">{item.name}</span>
            {badge && (
              <span className="flex-none rounded-full bg-surface-sunken px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-secondary">
                {badge}
              </span>
            )}
          </span>
          {connectedSummary ? (
            <span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-secondary">
              <Tooltip
                content={
                  connectedSummary.attention ? (reason ?? t('Needs attention')) : t('Connected')
                }
              >
                <span
                  className={clsx(
                    'h-1.5 w-1.5 flex-none rounded-full',
                    !connectedSummary.attention
                      ? 'bg-success'
                      : connectedSummary.limitReached
                        ? 'bg-status-danger'
                        : 'bg-status-attention',
                  )}
                />
              </Tooltip>
              <span className="sr-only">
                {connectedSummary.attention ? t('Needs attention:') : t('Connected:')}{' '}
              </span>
              <OverflowMarquee
                text={reason && !says.includes(reason) ? `${reason} · ${says}` : says}
                className="min-w-0"
              />
            </span>
          ) : (
            <OverflowMarquee
              text={item.description}
              className="mt-0.5 text-[12px] text-secondary"
            />
          )}
        </span>
      </button>
      <ChevronRight aria-hidden="true" className="h-4 w-4 flex-none text-tertiary" />
    </div>
  )
}
