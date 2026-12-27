import {
  ArrowUp,
  Ban,
  CircleAlert,
  CornerDownRight,
  Hourglass,
  ListPlus,
  LoaderCircle,
  RotateCw,
  X,
} from 'lucide-react'

import { t } from '../../../i18n'

import { sendingDraftIds } from './queuedAutoSend'
import { fileNameFromPath } from './textUtils'

import type { QueuedMessage } from './model'

// This person's messages waiting in the session queue, in the order they run.
// Rendered between the conversation and the composer so the user can see what
// runs next, run one sooner, and take back anything they no longer want. A usage hold on messages
// from someone else (an agent or a Trigger) shows its status line alone.
export function QueuedStrip({
  items,
  onRemove,
  onMoveUp,
  onSteer,
  onRetry,
  canSteer = false,
  approval,
}: {
  items: QueuedMessage[]
  onRemove: (queuedId: string) => void
  onMoveUp: (queuedId: string) => void
  onSteer: (queuedId: string) => void
  /** Send a message that was not sent again. */
  onRetry?: (item: QueuedMessage) => void
  canSteer?: boolean
  /** On a teammate's computer shared at "Ask me first": these wait for its owner, or were
   *  declined; or they wait for someone this person asked to sign the agent in. Said here,
   *  beside what waits, not in the banner above the composer. */
  approval?: { status: 'pending' | 'denied'; text: string } | null
}) {
  if (items.length === 0 && !approval) return null
  // A message being sent is no longer in the queue, so it cannot change places.
  const sending = sendingDraftIds()

  return (
    <div className="flex flex-col gap-2 pb-2 pt-3">
      {items.length > 0 && <div className="text-xs text-tertiary">{t('Queued messages')}</div>}
      {approval && (
        <div role="status" className="flex min-w-0 items-start gap-1.5 text-[12px] text-secondary">
          {approval.status === 'pending' ? (
            <Hourglass
              aria-hidden
              className="mt-px h-3.5 w-3.5 shrink-0 text-warning"
              strokeWidth={2}
            />
          ) : (
            <Ban aria-hidden className="mt-px h-3.5 w-3.5 shrink-0 text-error" strokeWidth={2} />
          )}
          <span className="min-w-0">{approval.text}</span>
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        {items.map((item, index) => {
          const label =
            item.text.trim() || item.filePaths.map(fileNameFromPath).join(', ') || t('Attachment')

          return (
            <div
              key={item.id}
              className="group flex items-center gap-2 rounded-lg border border-line-control/80 bg-state-selected px-2.5 py-1.5"
              title={label}
            >
              {item.failed ? (
                <CircleAlert
                  aria-hidden
                  className="h-3.5 w-3.5 flex-shrink-0 text-error"
                  strokeWidth={2}
                />
              ) : (
                <ListPlus className="h-3.5 w-3.5 flex-shrink-0 text-tertiary" strokeWidth={2} />
              )}
              <span className="flex-shrink-0 text-[11px] tabular-nums text-tertiary">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] text-secondary">{label}</div>
                <div className="flex flex-wrap gap-x-2 text-[11px] text-tertiary">
                  {item.failed ? (
                    <span role="status" className="text-error">
                      {t('Your message was not sent: {reason}', { reason: item.failed })}
                    </span>
                  ) : (
                    <span>
                      {approval?.status === 'pending'
                        ? t('Waiting')
                        : t('Runs after the turn ahead')}
                    </span>
                  )}
                  {item.filePaths.length > 0 && (
                    <span>
                      {item.filePaths.length > 1
                        ? t('{n} files', { n: item.filePaths.length })
                        : t('1 file')}
                    </span>
                  )}
                </div>
              </div>
              {index > 0 &&
                !item.failed &&
                !items[index - 1]!.failed &&
                !sending.has(item.id) &&
                !sending.has(items[index - 1]!.id) && (
                  <button
                    type="button"
                    onClick={() => onMoveUp(item.id)}
                    className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-tertiary transition-colors hover:bg-state-hover hover:text-main"
                    title={t('Move up')}
                    aria-label={t('Move up')}
                  >
                    <ArrowUp className="h-3 w-3" strokeWidth={2.2} />
                  </button>
                )}
              {item.failed ? (
                <button
                  type="button"
                  onClick={() => onRetry?.(item)}
                  className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-tertiary transition-colors hover:bg-state-hover hover:text-main"
                  title={t('Retry')}
                  aria-label={t('Retry')}
                >
                  <RotateCw className="h-3 w-3" strokeWidth={2.2} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onSteer(item.id)}
                  disabled={item.steering || item.unreadable || !canSteer}
                  className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-tertiary transition-colors enabled:hover:bg-state-hover enabled:hover:text-main disabled:opacity-40"
                  title={t('Send into the running turn')}
                  aria-label={t('Send into the running turn')}
                >
                  {item.steering ? (
                    <LoaderCircle className="h-3 w-3 animate-spin" strokeWidth={2.2} />
                  ) : (
                    <CornerDownRight className="h-3 w-3" strokeWidth={2.2} />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => onRemove(item.id)}
                className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-tertiary transition-colors hover:bg-state-hover hover:text-main"
                title={t('Take back')}
                aria-label={t('Take back')}
              >
                <X className="h-3 w-3" strokeWidth={2.2} />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
