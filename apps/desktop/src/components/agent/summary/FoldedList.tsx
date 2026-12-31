import { ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'

import { t } from '../../../i18n'

import { focusRingClass } from './ChatSummaryRows'

import type { ReactNode } from 'react'

/** The first `previewCount` rows of a list, the rest behind Show more / Show less. */
export function FoldedList<T>({
  items,
  previewCount,
  renderRow,
  chevron = false,
  // The rows' inset, so the text starts under their icons.
  moreClassName = '-mx-1.5',
}: {
  items: T[]
  previewCount: number
  renderRow: (item: T) => ReactNode
  /** Points the way the list folds, beside the label. */
  chevron?: boolean
  moreClassName?: string
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const hidden = items.length - previewCount
  const shown = expanded || hidden <= 0 ? items : items.slice(0, previewCount)
  let label = t('Show less')

  if (!expanded) label = hidden === 1 ? t('Show 1 more') : t('Show {count} more', { count: hidden })

  return (
    <>
      <div id={id} className="flex flex-col gap-0.5">
        {shown.map(renderRow)}
      </div>
      {hidden > 0 && (
        <button
          type="button"
          aria-controls={id}
          aria-expanded={expanded}
          className={`${moreClassName} mt-1 inline-flex items-center gap-1 self-start rounded-md px-1.5 py-1 text-xs text-secondary hover:bg-state-hover ${focusRingClass}`}
          onClick={() => setExpanded(!expanded)}
        >
          {label}
          {chevron && (
            <ChevronDown
              aria-hidden
              className={`h-3.5 w-3.5 ${expanded ? 'rotate-180' : ''}`}
              strokeWidth={1.8}
            />
          )}
        </button>
      )}
    </>
  )
}
