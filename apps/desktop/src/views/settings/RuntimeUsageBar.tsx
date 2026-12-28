import { RotateCw } from 'lucide-react'
import { Fragment } from 'react'

import { Tooltip } from '../../components/ui/tooltip'
import { t } from '../../i18n'
import {
  formatResetsDuration,
  formatResetsIn,
  mostConstrainedWindow,
  quotaDetailLines,
  quotaLeftPercent,
  quotaRows,
  quotaSummary,
  quotaWindowLine,
  quotaWindowTone,
  tightestQuotaRow,
} from '../../lib/runtimeQuota'

import { QUOTA_FILL_CLASS, QUOTA_LABEL_CLASS } from './runtimePresentation'

import type { QuotaRow } from '../../lib/runtimeQuota'
import type { RuntimeQuota, RuntimeQuotaWindow } from '../../types/runtime'
import type { ReactNode } from 'react'

/** Drains like a battery: full when nothing is spent, empty when the tightest
 *  window is used up. When that window resets sits on its right, in red once it
 *  is used up, since an empty bar alone also reads as nearly spent; every
 *  window's figures sit in the tooltip. In the composer chip (`chip`) the
 *  reset is the bare duration, and it is the first thing to go when the
 *  composer narrows, before the model chip drops its effort. Outside a
 *  container, as in the fallback pickers, it always shows. */
export function RuntimeUsageBar({ quota, chip = false }: { quota?: RuntimeQuota; chip?: boolean }) {
  const window = mostConstrainedWindow(quota)

  if (!window) return null
  const reset = formatResetsIn(window.resetsAt)

  return (
    <UsageTooltip quota={quota}>
      {chip ? (
        <ChipRows quota={quota} />
      ) : (
        <span className="flex shrink-0 items-center gap-1.5">
          <QuotaBar
            window={window}
            label={t('Usage remaining')}
            valueText={[quotaSummary(quota), reset].filter(Boolean).join(' · ') || undefined}
            className="h-1.5 w-10 shrink-0"
          />
          <ResetsIn
            resetsAt={window.resetsAt}
            className={
              quotaWindowTone(window) === 'exhausted'
                ? QUOTA_LABEL_CLASS.exhausted
                : 'text-tertiary'
            }
          />
        </span>
      )}
    </UsageTooltip>
  )
}

function UsageTooltip({
  quota,
  triggerClassName,
  children,
}: {
  quota?: RuntimeQuota
  triggerClassName?: string
  children: ReactNode
}) {
  return (
    <Tooltip
      triggerClassName={triggerClassName}
      content={
        <span className="flex flex-col gap-0.5">
          {quotaDetailLines(quota).map((line) => (
            <span key={line}>{line}</span>
          ))}
        </span>
      }
    >
      {children}
    </Tooltip>
  )
}

/** The composer chip: the session and weekly windows side by side, each a name, a 40px gauge and
 *  the share left. Only the tightest stays until the toolbar is 860px wide: at the 779px hero
 *  toolbar the chip has about 480px, and the name, the model chip and a second 40px window
 *  (about 110px) together need about 545px. A used-up window adds when it resets, in red. */
function ChipRows({ quota }: { quota?: RuntimeQuota }) {
  const rows = quotaRows(quota)
  const tightest = tightestQuotaRow(quota)?.window

  return (
    <span className="flex shrink-0 items-center gap-1">
      {rows.map((row) => (
        <ChipRow
          key={row.window.id}
          row={row}
          className={rows.length > 1 && row.window !== tightest ? 'hidden @[860px]:flex' : 'flex'}
        />
      ))}
    </span>
  )
}

/** One window as the chip reads it: its name, a 40px gauge, the share left, and when it resets
 *  once it is used up. */
function ChipRow({ row: { name, window }, className }: { row: QuotaRow; className: string }) {
  const tone = quotaWindowTone(window)
  const duration = formatResetsDuration(window.resetsAt)

  return (
    <span className={`items-center gap-[3px] whitespace-nowrap text-xs tabular-nums ${className}`}>
      <span className="max-w-[5.5rem] truncate text-tertiary" title={name}>
        {name}
      </span>
      <QuotaBar
        window={window}
        label={t('Usage remaining')}
        valueText={quotaWindowLine(window, new Date())}
        className="h-1.5 w-10 shrink-0"
      />
      <span className={QUOTA_LABEL_CLASS[tone]}>{String(quotaLeftPercent(window))}%</span>
      {tone === 'exhausted' && duration && (
        <span className={`flex items-center gap-0.5 ${QUOTA_LABEL_CLASS.exhausted}`}>
          <RotateCw aria-hidden className="size-3" />
          {duration}
        </span>
      )}
    </span>
  )
}

/** A runtime's usage on the one line a picker row has: only its tightest window, read as the
 *  composer chip reads it. Every window's figures sit in the tooltip. */
export function RuntimeUsageLine({ quota }: { quota?: RuntimeQuota }) {
  const row = tightestQuotaRow(quota)

  if (!row) return null

  return (
    <UsageTooltip quota={quota}>
      <ChipRow row={row} className="flex" />
    </UsageTooltip>
  )
}

/** A runtime's usage as one line per window: name, gauge, share left and when it resets. It
 *  fills a box of unknown width: the gauge gives way first, then the names, never the reset. */
export function RuntimeUsageRows({
  quota,
  inline,
}: {
  quota?: RuntimeQuota
  /** The windows side by side, each a name, a gauge and the share left; the tooltip has the rest. */
  inline?: boolean
}) {
  const rows = quotaRows(quota)

  if (rows.length === 0) return inline ? <span className="text-tertiary">—</span> : null
  if (inline)
    return (
      <UsageTooltip quota={quota}>
        <span className="flex items-center gap-4 text-xs tabular-nums">
          {rows.map(({ name, window }) => (
            <span key={window.id} className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-tertiary">{name}</span>
              <QuotaBar
                window={window}
                label={t('Usage remaining')}
                valueText={quotaWindowLine(window, new Date())}
                className="h-1.5 w-12 shrink-0"
              />
              <span className={QUOTA_LABEL_CLASS[quotaWindowTone(window)]}>
                {String(quotaLeftPercent(window))}%
              </span>
            </span>
          ))}
        </span>
      </UsageTooltip>
    )

  return (
    // The tooltip's wrapper and the grid fill the box, or the gauge stays at its floor.
    <UsageTooltip quota={quota} triggerClassName="w-full min-w-0">
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,max-content)_minmax(1.5rem,1fr)_auto_max-content] items-center gap-x-2 gap-y-1 text-xs tabular-nums">
        {rows.map(({ name, window }) => {
          const tone = quotaWindowTone(window)
          const duration = formatResetsDuration(window.resetsAt)

          return (
            <Fragment key={window.id}>
              <span className="truncate text-tertiary" title={name}>
                {name}
              </span>
              <QuotaBar
                window={window}
                label={t('Usage remaining')}
                valueText={quotaWindowLine(window, new Date())}
                className="h-1.5"
              />
              <span className={`text-right ${QUOTA_LABEL_CLASS[tone]}`}>
                {String(quotaLeftPercent(window))}%
              </span>
              <span
                className={`flex items-center gap-0.5 whitespace-nowrap ${
                  tone === 'exhausted' ? QUOTA_LABEL_CLASS.exhausted : 'text-tertiary'
                }`}
              >
                {duration ? (
                  <>
                    <RotateCw aria-hidden className="size-3" />
                    {duration}
                  </>
                ) : (
                  '—'
                )}
              </span>
            </Fragment>
          )
        })}
      </span>
    </UsageTooltip>
  )
}

/** One usage window as a bar that drains like a battery, coloured by how much
 *  is spent, and empty once it is used up. Every quota bar draws it, so they all
 *  read the same way. */
export function QuotaBar({
  window,
  label,
  valueText,
  className,
}: {
  window: RuntimeQuotaWindow
  label: string
  valueText?: string
  className: string
}) {
  const left = quotaLeftPercent(window)
  const tone = quotaWindowTone(window)

  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={left}
      aria-valuetext={valueText}
      className={`block overflow-hidden rounded-full bg-surface-sunken ${className}`}
    >
      <span
        className={`block h-full rounded-full ${QUOTA_FILL_CLASS[tone]}`}
        style={{ width: `${String(left)}%` }}
      />
    </span>
  )
}

/** The widest a reset reads, under a day and past one. */
const WIDEST_MINUTES = [23 * 60 + 59, 29 * 1440 + 23 * 60]

/** When a usage window resets, as it sits on the right of every usage bar. */
export function ResetsIn({
  resetsAt,
  className = 'text-tertiary',
}: {
  resetsAt: string | null | undefined
  className?: string
}) {
  // Every reset takes the room of the widest, even an unknown one, so bars stacked above
  // one another end at the same x and the text never moves a bar as it ticks.
  const widest = WIDEST_MINUTES.map((minutes) =>
    formatResetsIn(new Date(minutes * 60_000).toISOString(), new Date(0)),
  )

  return (
    <span
      className={`grid shrink-0 justify-items-end whitespace-nowrap text-xs tabular-nums ${className}`}
    >
      {widest.map((text) => (
        <span key={text} aria-hidden className="invisible [grid-area:1/1]">
          {text}
        </span>
      ))}
      <span className="[grid-area:1/1]">{formatResetsIn(resetsAt)}</span>
    </span>
  )
}
