import clsx from 'clsx'
import { Bot, LayoutDashboard } from 'lucide-react'

import type { TeamBoardCard } from './teamBoardCard'

// A soft square with a hairline around it. A Bot's board wears the Bot; the
// rest wear the Boards mark.
const BOX = 'size-7 rounded-md'
const TILE =
  'flex shrink-0 items-center justify-center overflow-hidden bg-[var(--sidebar-overlay-hover)] text-secondary ring-1 ring-inset ring-line-control'

export function TeamBoardIcon({ icon }: { icon: TeamBoardCard['icon'] }) {
  const Glyph = icon === 'bot' ? Bot : LayoutDashboard

  return (
    <span aria-hidden className={clsx(TILE, BOX)}>
      <Glyph strokeWidth={1.8} className="size-3.5" />
    </span>
  )
}
