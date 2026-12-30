import { Collapsible } from '@base-ui/react/collapsible'
import clsx from 'clsx'
import { RotateCw as RotateCwIcon, ChevronRight as ChevronRightIcon } from 'lucide-react'
import { useEffect } from 'react'

import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { UiIcon } from '../../components/ui/ui-icon'
import { t } from '../../i18n'
import { useDeviceAuditQuery } from '../../lib/query/account'

import {
  commandPreview,
  formatActivityTime,
  formatDuration,
  originLabel,
  outcomeSummary,
} from './deviceActivity'
import { LoadFailed } from './shared'

import type { OutcomeTone } from './deviceActivity'
import type { DeviceExecAuditEntry } from '../../api'
import type { ReactNode } from 'react'

const EMPTY_CLASSES =
  'rounded-lg border border-line-control/60 bg-surface p-4 text-[13px] text-tertiary'

const TONE_CLASSES: Record<OutcomeTone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
  muted: 'text-tertiary',
}

function ActivityRow({
  entry,
  canOpenConversation,
  onOpenConversation,
}: {
  entry: DeviceExecAuditEntry
  canOpenConversation: boolean
  onOpenConversation?: (sessionId: string) => void
}) {
  const outcome = outcomeSummary(entry)
  const preview = commandPreview(entry.command)
  const title = entry.conversationTitle ?? t('Untitled task')

  return (
    <div className="border-t border-line-control/60 bg-surface px-4 py-2.5 first:border-t-0">
      <div className="flex items-center gap-2 text-[11px] text-tertiary">
        <span title={new Date(entry.requestedAt).toLocaleString()}>
          {formatActivityTime(entry.requestedAt)}
        </span>
        <span>·</span>
        <span>{originLabel(entry.origin)}</span>
        <span>·</span>
        {canOpenConversation && onOpenConversation ? (
          <button
            type="button"
            onClick={() => onOpenConversation(entry.sessionId)}
            className="min-w-0 truncate text-secondary hover:text-main hover:underline"
          >
            {title}
          </button>
        ) : (
          <span className="min-w-0 truncate">{title}</span>
        )}
        <span className="ml-auto flex-shrink-0 whitespace-nowrap">
          <span className={clsx('font-medium', TONE_CLASSES[outcome.tone])}>{outcome.label}</span>
          {entry.outcome !== 'rejected' && entry.durationMs !== null && (
            <span> · {formatDuration(entry.durationMs)}</span>
          )}
        </span>
      </div>
      {preview.truncated ? (
        <Collapsible.Root className="mt-1">
          <Collapsible.Trigger className="group flex w-full min-w-0 items-center gap-1.5 text-left font-mono text-[12px] text-main">
            <UiIcon
              size={14}
              icon={ChevronRightIcon}
              className="h-3.5 w-3.5 flex-shrink-0 text-tertiary transition-transform group-data-[panel-open]:rotate-90"
            />
            <span className="truncate group-data-[panel-open]:hidden">{preview.text}</span>
            <span className="hidden text-tertiary group-data-[panel-open]:inline">
              {t('Full command')}
            </span>
          </Collapsible.Trigger>
          <Collapsible.Panel className="t-acc-collapsible">
            <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface px-2.5 py-2 font-mono text-[12px] text-main">
              {entry.command}
            </pre>
          </Collapsible.Panel>
        </Collapsible.Root>
      ) : (
        // An end-to-end encrypted team's entries have no command.
        preview.text && (
          <div className="mt-1 truncate font-mono text-[12px] text-main">{preview.text}</div>
        )
      )}
    </div>
  )
}

export function DeviceActivityList({
  currentTeamId,
  onOpenConversation,
}: {
  currentTeamId?: string
  onOpenConversation?: (sessionId: string) => void
}) {
  const audit = useDeviceAuditQuery()
  const entries = audit.data?.pages.flatMap((page) => page.entries) ?? null
  const loading = audit.isFetching

  useEffect(() => {
    if (audit.error) toast.apiError(t('Could not load recent activity'), audit.error)
  }, [audit.error])

  let body: ReactNode

  if (entries === null) {
    body = audit.isError ? (
      <LoadFailed
        message={t('Couldn’t load recent activity.')}
        onRetry={() => void audit.refetch()}
      />
    ) : (
      <p className={EMPTY_CLASSES}>{t('Loading…')}</p>
    )
  } else if (entries.length === 0) {
    body = <p className={EMPTY_CLASSES}>{t('Nothing has run on this computer yet.')}</p>
  } else {
    body = (
      <>
        <div className="overflow-hidden rounded-lg border border-line-control/60">
          {entries.map((entry) => (
            <ActivityRow
              key={entry.id}
              entry={entry}
              canOpenConversation={entry.teamId === currentTeamId}
              onOpenConversation={onOpenConversation}
            />
          ))}
        </div>
        {audit.hasNextPage && (
          <div className="mt-2 flex justify-center">
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => void audit.fetchNextPage()}
            >
              {audit.isFetchingNextPage ? t('Loading…') : t('Load more')}
            </Button>
          </div>
        )}
      </>
    )
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[13px] font-semibold text-main">{t('Recent activity')}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('Refresh recent activity')}
          disabled={loading}
          onClick={() => void audit.refetch()}
        >
          <UiIcon
            size={16}
            icon={RotateCwIcon}
            className={clsx('h-4 w-4', loading && 'animate-spin')}
          />
        </Button>
      </div>
      {body}
      <p className="mt-2 text-[11px] text-tertiary">
        {t(
          "Kept for 90 days. Command output isn't recorded here; obvious tokens are masked on a best-effort basis.",
        )}
      </p>
    </div>
  )
}
