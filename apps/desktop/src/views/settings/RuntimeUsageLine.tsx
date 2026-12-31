import { RotateCw } from 'lucide-react'

import { t } from '../../i18n'
import {
  formatResetsDuration,
  pickerQuotaRow,
  quotaLeftPercent,
  quotaWindowLine,
  quotaWindowTone,
} from '../../lib/runtimeQuota'

import { QUOTA_LABEL_CLASS } from './runtimePresentation'

import type { RuntimeQuota } from '../../types/runtime'

/** A runtime's usage on the one line a picker row has: its `pickerQuotaRow` window's name and share
 *  left, in a column of its own, or only the reset once it is used up. The row's `UsageTooltip`
 *  has every window's figures. */
export function RuntimeUsageLine({
  quota,
  unreported = false,
}: {
  quota?: RuntimeQuota
  /** Say so when the runtime reports no usage, instead of leaving the space empty. */
  unreported?: boolean
}) {
  const row = pickerQuotaRow(quota)

  if (!row)
    return unreported ? (
      <span className="text-xs text-tertiary">{t('Usage not reported')}</span>
    ) : null
  const { name, window } = row
  const tone = quotaWindowTone(window)
  const exhausted = tone === 'exhausted'
  const duration = exhausted && formatResetsDuration(window.resetsAt)

  return (
    <span
      role="img"
      aria-label={quotaWindowLine(window, new Date())}
      className="flex items-center gap-1 whitespace-nowrap text-xs tabular-nums"
    >
      {duration ? (
        <span className="flex items-center gap-0.5 text-tertiary">
          <RotateCw aria-hidden className="size-3" />
          {duration}
        </span>
      ) : (
        <>
          <span className="text-tertiary">{name}</span>
          <span
            className={`w-[5ch] text-right ${exhausted ? 'text-tertiary' : QUOTA_LABEL_CLASS[tone]}`}
          >
            {String(quotaLeftPercent(window))}%
          </span>
        </>
      )}
    </span>
  )
}
