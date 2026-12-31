import clsx from 'clsx'
import { useState } from 'react'

import { t } from '../../../i18n'
import { usageTone } from '../../../lib/runtimeQuota'
import { QUOTA_FILL_CLASS, QUOTA_LABEL_CLASS } from '../../../views/settings/runtimePresentation'

import type { SelectorMetrics } from './selectorBoxes'

/** Data fill, as the agents' usage meters, turning warning from 80% and error from 95%. */
function meterTone(value: number) {
  const tone = usageTone(value)

  return { bar: QUOTA_FILL_CLASS[tone], text: QUOTA_LABEL_CLASS[tone] || 'text-secondary' }
}

function percent(value: number) {
  return `${String(Math.round(value))}%`
}

/** CPU, memory and disk as labelled bars, each only once it reaches the warning level. */
export function SelectorBoxMeters({
  metrics,
  leftOver,
  held,
  diskHint,
}: {
  /** Null without a live reading. */
  metrics: SelectorMetrics | null
  /** The reading is from the last time the menu was open: it shows, but is not kept. */
  leftOver?: boolean
  /** The pointer is on the menu: no meter comes or goes, so no row moves under it. */
  held: boolean
  /** Said on the disk meter once the disk is almost full (see `diskMeterHint`). */
  diskHint?: string | null
}) {
  const meters: [string, number][] = metrics
    ? [
        ['CPU', metrics.cpu],
        ['MEM', metrics.memory],
        ['DISK', metrics.disk],
      ]
    : []
  // Kept while the menu is open, so a reading around 80% does not come and go.
  const [kept, setKept] = useState<readonly string[]>([])
  const wanted = meters.filter(
    ([label, value]) => usageTone(value) !== 'ok' || kept.includes(label),
  )
  const [drawn, setDrawn] = useState(wanted)
  // Under the pointer, the meters last drawn stay, with their latest values.
  const visible = held
    ? drawn.map((last) => meters.find(([label]) => label === last[0]) ?? last)
    : wanted

  if (String(visible) !== String(drawn)) setDrawn(visible)
  if (!held && !leftOver && wanted.length !== kept.length) setKept(wanted.map(([label]) => label))

  if (visible.length === 0) return null

  return (
    <span className="mt-2 grid grid-cols-3 gap-3">
      {visible.map(([label, value]) => (
        <span
          key={label}
          title={label === 'DISK' ? (diskHint ?? undefined) : undefined}
          role="meter"
          aria-label={t('{label} usage', { label })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={value}
          aria-valuetext={t('{percent} used', { percent: percent(value) })}
        >
          <span className="flex justify-between gap-1 text-[10px] text-tertiary">
            <span>{label}</span>
            <span className={clsx('text-[11px] tabular-nums', meterTone(value).text)}>
              {percent(value)}
            </span>
          </span>
          <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-surface-sunken">
            <span
              className={clsx('block h-full rounded-full', meterTone(value).bar)}
              style={{ width: percent(value) }}
            />
          </span>
        </span>
      ))}
    </span>
  )
}
