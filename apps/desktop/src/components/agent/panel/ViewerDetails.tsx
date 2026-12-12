import clsx from 'clsx'

import { t } from '../../../i18n'

import { KIND_ICON } from './viewerItems'

import type { ViewerItem } from './viewerItems'

/** The viewer's side panel: the shown file's name and size, and the rest of its group to jump to. */
export function ViewerDetails({
  items,
  index,
  size,
  onSelect,
}: {
  items: readonly ViewerItem[]
  index: number
  /** Pixel size of the shown image, once it has loaded. */
  size?: { width: number; height: number }
  onSelect: (index: number) => void
}) {
  const item = items.at(index)

  return (
    <aside
      aria-label={t('Details')}
      className="mb-1 mr-4 mt-10 flex w-64 flex-shrink-0 flex-col overflow-hidden rounded-xl border border-main bg-elevated text-[12px] text-secondary shadow-2xl"
    >
      <div className="border-b border-main px-3 py-2.5">
        <div className="break-words text-[13px] font-medium text-main">{item?.fileName}</div>
        {size && size.width > 0 && (
          <div className="mt-0.5 tabular-nums text-tertiary">
            <span className="sr-only">{t('Dimensions')} </span>
            {size.width} × {size.height}
          </div>
        )}
      </div>
      {items.length > 1 && (
        <ol className="min-h-0 flex-1 space-y-0.5 overflow-y-auto scrollbar-thin p-1.5">
          {items.map((entry, n) => {
            const Icon = KIND_ICON[entry.kind]

            return (
              <li key={`${String(n)}:${entry.fileName}`}>
                <button
                  type="button"
                  aria-current={n === index || undefined}
                  onClick={() => onSelect(n)}
                  className={clsx(
                    'flex w-full items-center gap-2 rounded-lg p-1.5 text-left outline-none transition-colors hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-line-focus motion-reduce:transition-none',
                    n === index && 'bg-state-selected text-main',
                  )}
                >
                  <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center overflow-hidden rounded-md border border-line-control bg-surface-sheet text-tertiary">
                    {entry.kind === 'image' && entry.url ? (
                      <img src={entry.url} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <Icon className="h-4 w-4" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{entry.fileName}</span>
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </aside>
  )
}
