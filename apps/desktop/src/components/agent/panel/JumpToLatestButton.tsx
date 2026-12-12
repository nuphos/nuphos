import clsx from 'clsx'
import { ArrowDownToLine } from 'lucide-react'

import { t } from '../../../i18n'

/** Floats over the transcript bottom while the reader is up in history; names how
 *  many messages arrived since they left the bottom. */
export function JumpToLatestButton({
  unseen,
  onClick,
  overlayHeight = 0,
}: {
  unseen: number
  onClick: () => void
  overlayHeight?: number
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ bottom: overlayHeight + 12 }}
      className={clsx(
        'absolute left-1/2 z-20 flex h-9 -translate-x-1/2 items-center justify-center gap-1.5 rounded-full bg-surface-raised text-primary shadow-[0_2px_12px_rgba(0,0,0,0.18)] transition-[transform,color,border-color,background-color] hover:-translate-x-1/2 hover:-translate-y-0.5 hover:bg-surface-sheet',
        unseen > 0 ? 'px-3.5 text-[13px] font-medium' : 'w-9',
      )}
      title={t('Jump to latest')}
      aria-label={unseen > 0 ? undefined : t('Jump to latest')}
    >
      <ArrowDownToLine className="h-4 w-4 shrink-0" strokeWidth={1.8} />
      {unseen > 0 && (
        <span className="whitespace-nowrap">
          {unseen === 1
            ? t('1 new message')
            : t('{n} new messages', { n: unseen.toLocaleString() })}
        </span>
      )}
    </button>
  )
}
