import clsx from 'clsx'
import { ChevronRight, LayoutDashboard } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../../../api'
import { t } from '../../../i18n'
import { Checkbox } from '../../ui/checkbox'

import { pinKey } from './homePins'
import { runnerOutput } from './homeRunnerState'

import type { HomeLayout } from '../../../types/team.ts'
import type { HomePin } from './homePins'
import type { LucideIcon } from 'lucide-react'

type PinOption = { key: string; title: string; pinned: boolean; toggle: () => void }

const rowClass =
  'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none transition-colors hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-line-focus'

function Skeleton() {
  return (
    <div className="space-y-1.5">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-8 rounded-md bg-state-selected animate-pulse" />
      ))}
    </div>
  )
}

/** A Board or dashboard that opens to its panels, each pinned or unpinned by its checkbox. */
function SourceRow<T>({
  name,
  icon: Icon,
  count,
  load,
  option,
}: {
  name: string
  icon: LucideIcon
  /** How many of its panels are pinned. */
  count: number
  load: () => Promise<T[]>
  option: (panel: T) => PinOption
}) {
  const [open, setOpen] = useState(false)
  const [panels, setPanels] = useState<T[] | null>(null)
  const toggle = () => {
    setOpen(!open)
    if (panels) return
    load().then(setPanels, () => setPanels([]))
  }

  return (
    <li>
      <button type="button" aria-expanded={open} onClick={toggle} className={rowClass}>
        <ChevronRight
          className={clsx(
            'h-3.5 w-3.5 flex-none text-tertiary transition-transform motion-reduce:transition-none',
            open && 'rotate-90',
          )}
          strokeWidth={2}
        />
        <Icon className="h-3.5 w-3.5 flex-none text-secondary" strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate text-main">{name}</span>
        {count > 0 && (
          <span className="text-[11px] text-secondary tabular-nums">
            {count === 1 ? t('1 pinned') : t('{n} pinned', { n: count })}
          </span>
        )}
      </button>
      {open && (
        <div className="py-1 pl-7">
          {panels === null && <Skeleton />}
          {panels?.length === 0 && (
            <div className="px-2 py-1.5 text-[12px] text-tertiary">{t('No panels')}</div>
          )}
          {panels?.map((panel) => {
            const { key, title, pinned, toggle: pin } = option(panel)

            return (
              <label key={key} className={clsx(rowClass, 'cursor-pointer')}>
                <Checkbox
                  checked={pinned}
                  onCheckedChange={pin}
                  className="data-[checked]:border-action-primary data-[checked]:bg-action-primary"
                />
                <span className="min-w-0 flex-1 truncate text-secondary">{title}</span>
              </label>
            )
          })}
        </div>
      )}
    </li>
  )
}

/** A Board's runners by the titles of what they wrote; output no card can draw is left out. */
async function boardPanels(teamId: string, boardId: string) {
  const [runners, items] = await Promise.all([
    api.teamBoardRunners(teamId, boardId),
    api.teamBoardItems(teamId, boardId),
  ])

  return runners.flatMap((runner, index) => {
    const data = items.find((item) => item.id === runner.id)?.data
    const title = runnerOutput(data)?.title

    if (!title && data?.output !== undefined) return []

    return [{ id: runner.id, title: title ?? t('Panel {n}', { n: index + 1 }) }]
  })
}

/** A read that fails lists nothing, so one source never hides the other. */
function useList<T>(load: () => Promise<T[]>, key: string): T[] | null {
  const [list, setList] = useState<T[] | null>(null)

  useEffect(() => {
    let alive = true

    load().then(
      (next) => alive && setList(next),
      () => alive && setList([]),
    )

    return () => {
      alive = false
    }
    // `load` is made anew each render; `key` says when to read again.
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  return list
}

/** The gallery's panel picker: Boards with runners and dashboards, each opening to its panels. */
export function GalleryPanelPicker({
  teamId,
  layout,
  onToggle,
}: {
  teamId: string
  layout: HomeLayout
  onToggle: (pin: HomePin) => void
}) {
  const boards = useList(
    async () => (await api.teamBoardsList(teamId)).filter((board) => board.runnerCount),
    teamId,
  )
  // A converted dashboard's panels are offered by its Board above.
  const dashboards = useList(
    async () => (await api.dashboardsList(teamId)).filter((d) => !d.convertedAt),
    teamId,
  )
  const runners = layout.runners ?? []
  const pinned = new Set([...layout.panels, ...runners].map(pinKey))
  const option = (pin: HomePin, title: string): PinOption => {
    const key = pinKey(pin)

    return { key, title, pinned: pinned.has(key), toggle: () => onToggle(pin) }
  }

  if (boards === null || dashboards === null) return <Skeleton />
  if (boards.length === 0 && dashboards.length === 0) {
    return <div className="px-2 py-6 text-center text-[12.5px] text-tertiary">{t('No panels')}</div>
  }

  return (
    <ul className="space-y-0.5">
      {boards.map((board) => (
        <SourceRow
          key={board.id}
          name={board.title}
          icon={LayoutDashboard}
          count={runners.filter((pin) => pin.boardId === board.id).length}
          load={() => boardPanels(teamId, board.id)}
          option={(panel) => option({ boardId: board.id, itemId: panel.id }, panel.title)}
        />
      ))}
      {dashboards.map((dashboard) => (
        <SourceRow
          key={dashboard.id}
          name={dashboard.name}
          icon={LayoutDashboard}
          count={layout.panels.filter((pin) => pin.dashboardId === dashboard.id).length}
          load={() => api.dashboardsGet(teamId, dashboard.id).then((detail) => detail.panels)}
          option={(panel) => option({ dashboardId: dashboard.id, panelId: panel.id }, panel.title)}
        />
      ))}
    </ul>
  )
}
