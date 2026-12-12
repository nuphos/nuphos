import { Button as BaseButton } from '@base-ui/react/button'
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'
import clsx from 'clsx'
import { Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../../../api'
import { t } from '../../../i18n'
import { Avatar } from '../../Avatar'
import { AgentAvatar } from '../AgentAvatar'

import { RangePill } from './homeRangePill'
import { ACTIVITY_RANGES, heatmapRows } from './teamActivity'

import type { HeatCell } from './teamActivity'
import type { TeamActivity, TeamActivityRange } from '../../../types/team.ts'

// Empty, then four steps of the busiest cell, GitHub-style. Shades are themed
// in index.css (--color-heatmap-*).
const LEVELS = ['bg-heatmap-0', 'bg-heatmap-1', 'bg-heatmap-2', 'bg-heatmap-3', 'bg-heatmap-4']
const MAX_TITLES = 6
const time = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const day = (d: Date) =>
  d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' })
const span = (c: HeatCell) => `${day(c.start)} ${time(c.start)}–${time(c.end)}`
const slotLabel = (minutes: number) =>
  minutes < 60 ? t('{n} min', { n: minutes }) : t('{n} h', { n: minutes / 60 })

type Hover = { el: Element; name: string; cell: HeatCell }

// Long enough to move the pointer from a cell onto the tooltip to click it.
const CLOSE_DELAY_MS = 150

function CellTooltip({
  hover,
  onKeep,
  onLeave,
  onOpenSession,
}: {
  hover: Hover | null
  onKeep: () => void
  onLeave: () => void
  onOpenSession?: (sessionId: string, title: string) => void
}) {
  return (
    <TooltipPrimitive.Root open={hover !== null}>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          anchor={hover?.el}
          side="top"
          sideOffset={6}
          className="z-floating"
        >
          <TooltipPrimitive.Popup
            onMouseEnter={onKeep}
            onMouseLeave={onLeave}
            className="max-w-[300px] rounded-lg border border-line-control/60 bg-main px-1.5 py-1.5 text-[11.5px] leading-snug text-secondary shadow-[0_10px_28px_-6px_rgba(0,0,0,0.6)] outline-none"
          >
            {hover && (
              <>
                <div className="px-1 text-main">{hover.name}</div>
                <div className="mb-1 px-1 text-tertiary">{span(hover.cell)}</div>
                {hover.cell.sessions.length === 0 ? (
                  <div className="px-1 text-tertiary">{t('Nothing running')}</div>
                ) : (
                  <div className="space-y-px">
                    {hover.cell.sessions.slice(0, MAX_TITLES).map((s) => {
                      // Another member's title is an administrator's to see.
                      const title = s.title ?? t('Conversation')

                      return (
                        <BaseButton
                          key={s.id}
                          onClick={() => onOpenSession?.(s.id, title)}
                          className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left outline-none transition-colors hover:bg-state-hover hover:text-main focus-visible:bg-state-hover"
                        >
                          <AgentAvatar agentId={s.id} provider={s.runtime} size={14} />
                          <span className="truncate">{title || t('Untitled task')}</span>
                        </BaseButton>
                      )
                    })}
                    {hover.cell.sessions.length > MAX_TITLES && (
                      <div className="px-1 text-tertiary">
                        {t('and {n} more', { n: hover.cell.sessions.length - MAX_TITLES })}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

/**
 * Who on the team has been running agents, and when, from `activity`: a row
 * per member across the whole range, each cell one slot, darker the more of
 * their sessions ran in it. Hovering a cell names the sessions. A skeleton
 * shows while `activity` is null. Without `onRange` the range cannot be
 * changed, as in a preview.
 */
export function TeamActivityView({
  activity,
  range,
  onRange,
  onOpenConversation,
}: {
  activity: TeamActivity | null
  range: TeamActivityRange
  onRange?: (range: TeamActivityRange) => void
  onOpenConversation?: (sessionId: string, title: string) => void
}) {
  const [hover, setHover] = useState<Hover | null>(null)
  const closeTimer = useRef<number | null>(null)
  const keep = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
    closeTimer.current = null
  }
  const leave = () => {
    keep()
    closeTimer.current = window.setTimeout(() => setHover(null), CLOSE_DELAY_MS)
  }
  const slotMinutes = ACTIVITY_RANGES.find((r) => r.value === range)?.slotMinutes ?? 60

  const rows = activity ? heatmapRows(activity) : null
  const first = rows?.[0]?.cells
  const ticks = first
    ? [0, 0.25, 0.5, 0.75, 1].map(
        (f) => first[Math.min(first.length - 1, Math.round(f * (first.length - 1)))],
      )
    : []

  return (
    <section className="flex h-full min-w-0 flex-col rounded-lg border border-line-control/60 p-3">
      <div className="home-card-drag cursor-grab active:cursor-grabbing mb-3 flex items-center gap-1.5 px-1 text-[12px] text-secondary">
        <Users className="h-3.5 w-3.5" strokeWidth={1.8} />
        <span>{t('Team activity')}</span>
        <span className="text-tertiary">
          · {t('{slot} per cell', { slot: slotLabel(slotMinutes) })}
        </span>
        {onRange && (
          <RangePill
            className="ml-auto"
            options={ACTIVITY_RANGES}
            value={range}
            onChange={onRange}
          />
        )}
      </div>
      {rows ? (
        <div
          // Keep sparse teams compact; larger teams scroll inside the card.
          className="flex min-h-0 flex-1 flex-col gap-[3px] overflow-y-auto scrollbar-thin"
          onMouseLeave={leave}
        >
          {rows.map((row) => (
            <div key={row.id} className="flex h-7 min-h-7 shrink-0 gap-2">
              <span className="flex w-28 flex-shrink-0 items-center gap-1.5 self-center truncate text-[11.5px] text-secondary">
                <Avatar src={row.avatarURL} name={row.name} size={16} className="rounded-full" />
                <span className="truncate">{row.name}</span>
              </span>
              <div
                className="grid min-w-0 flex-1 gap-[2px]"
                style={{
                  gridTemplateColumns: `repeat(${String(row.cells.length)}, minmax(0, 1fr))`,
                }}
              >
                {row.cells.map((cell, i) => (
                  <div
                    key={i}
                    onMouseEnter={(e) => {
                      keep()
                      setHover({ el: e.currentTarget, name: row.name, cell })
                    }}
                    className={clsx('rounded-[2px]', LEVELS[cell.level])}
                  />
                ))}
              </div>
            </div>
          ))}
          <div className="flex flex-none items-center gap-2 pt-1.5">
            <span className="w-28 flex-shrink-0" />
            <div className="flex flex-1 justify-between text-[10.5px] text-tertiary">
              {ticks.map((c, i) =>
                c ? <span key={i}>{range === '1d' ? time(c.start) : day(c.start)}</span> : null,
              )}
            </div>
          </div>
          <div className="flex flex-none items-center justify-end gap-1 pt-1 text-[10.5px] text-tertiary">
            <span>{t('Less')}</span>
            {LEVELS.map((cls) => (
              <span key={cls} className={clsx('h-2.5 w-2.5 rounded-[2px]', cls)} />
            ))}
            <span>{t('More|heatmap')}</span>
          </div>
          <CellTooltip
            hover={hover}
            onKeep={keep}
            onLeave={leave}
            onOpenSession={(id, title) => {
              setHover(null)
              onOpenConversation?.(id, title)
            }}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 rounded-md bg-state-selected animate-pulse" />
      )}
    </section>
  )
}

/**
 * The team activity card on the home page: loads the activity for its range,
 * refreshing as often as a slot moves on.
 */
export function TeamActivityCard({
  teamId,
  onOpenConversation,
}: {
  teamId: string
  onOpenConversation?: (sessionId: string, title: string) => void
}) {
  const [range, setRange] = useState<TeamActivityRange>('7d')
  // Kept with the range it answers, so switching range shows the skeleton
  // until the new range arrives instead of the old grid.
  const [loaded, setLoaded] = useState<TeamActivity | null>(null)
  const slotMinutes = ACTIVITY_RANGES.find((r) => r.value === range)?.slotMinutes ?? 60

  useEffect(() => {
    let alive = true
    const refresh = () =>
      void api.atlasGetTeamActivity(teamId, range).then(
        (next) => alive && setLoaded(next),
        () => {},
      )

    refresh()
    // The server's answer only moves a slot at a time; asking sooner gains nothing.
    const timer = setInterval(refresh, slotMinutes * 60_000)

    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [teamId, range, slotMinutes])

  return (
    <TeamActivityView
      activity={loaded?.range === range ? loaded : null}
      range={range}
      onRange={setRange}
      onOpenConversation={onOpenConversation}
    />
  )
}
