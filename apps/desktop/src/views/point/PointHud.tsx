import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'

import { SURFACE } from './pointParts'
import { cardPosition, EDGE, windowName } from './pointPlacement'
import { PointStageCard } from './PointStageCard'
import { usePointQuestion } from './usePointQuestion'

import type { PointAsk } from '../../api/app-types'
import type { PointStage } from './usePointQuestion'

// The Point and Ask HUD: a transparent window over the display the pointer was on. It marks the
// spot and the window pictured, and holds the question's card beside the pointer, or Sent in the
// display's corner.

const ORANGE = '#F47A3F'
/** Steps with no picture behind them, or past it, leave nothing marked. */
const UNMARKED = new Set<PointStage['kind']>(['screen', 'restart', 'capture', 'sent'])

/** The spot pointed at, and the window around it with its name. */
function Marks({ ask }: { ask: PointAsk }) {
  const bounds = ask.window?.bounds

  return (
    <>
      {ask.window && bounds && (
        <div
          className="pointer-events-none absolute rounded-xl border-2"
          style={{
            left: bounds.x,
            top: bounds.y,
            width: bounds.width,
            height: bounds.height,
            borderColor: ORANGE,
          }}
        >
          <span
            className={`absolute left-0 max-w-full truncate rounded-md px-2 py-0.5 text-[12px] font-medium text-[#1A1917] ${
              // A window at the top of the display has its name inside.
              bounds.y < 28 ? 'left-1.5 top-1.5' : 'bottom-full mb-1.5'
            }`}
            style={{ backgroundColor: ORANGE }}
          >
            {windowName(ask.window)}
          </span>
        </div>
      )}
      <div
        className="pointer-events-none absolute size-[34px] rounded-full border-2 border-white"
        style={{ left: ask.point.x - 17, top: ask.point.y - 17 }}
      >
        <div
          className="flex size-full items-center justify-center rounded-full border-2"
          style={{ borderColor: ORANGE, backgroundColor: `${ORANGE}2E` }}
        >
          <div className="size-2 rounded-full" style={{ backgroundColor: ORANGE }} />
        </div>
      </div>
    </>
  )
}

export function PointHud() {
  const q = usePointQuestion()
  const { ask, stage } = q
  // The card's size places it; it shows once measured.
  const card = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const shown = ask !== null

  // Clicks reach the HUD only over its card, or a list the card opened (it may reach past it).
  useEffect(() => {
    let captures = false
    const onMove = (event: MouseEvent) => {
      const over =
        event.target instanceof Element &&
        event.target.closest('[data-point-card], [role="listbox"]') !== null

      if (over === captures) return
      captures = over
      void window.api.pointHudCapturesMouse(over)
    }

    window.addEventListener('mousemove', onMove)

    return () => window.removeEventListener('mousemove', onMove)
  }, [])

  useEffect(() => {
    const node = card.current

    if (!node) return
    const observer = new ResizeObserver(() =>
      setSize({ width: node.offsetWidth, height: node.offsetHeight }),
    )

    observer.observe(node)

    return () => observer.disconnect()
  }, [shown])

  if (!ask) return null
  const { display } = ask
  const position =
    stage.kind === 'sent'
      ? { x: display.width - size.width - EDGE, y: display.height - size.height - EDGE }
      : cardPosition(ask.point, size, display)

  return (
    <div className="relative h-full w-full select-none overflow-hidden">
      {ask.picture && !UNMARKED.has(stage.kind) && <Marks ask={ask} />}
      <div
        ref={card}
        className={clsx(
          'group absolute empty:hidden',
          // The question's capsule draws its own face.
          stage.kind !== 'confirm' && `overflow-hidden rounded-2xl p-4 ${SURFACE}`,
        )}
        style={{ left: position.x, top: position.y, visibility: size.width ? 'visible' : 'hidden' }}
        data-point-card
      >
        <PointStageCard q={q} ask={ask} />
      </div>
    </div>
  )
}
