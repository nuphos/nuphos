import clsx from 'clsx'
import { ChevronLeft, ChevronRight } from 'lucide-react'

/**
 * Previous and next at the image's sides, so a group steps without a trip to the bar. The bar's
 * own buttons stay the accessible ones (and ← →), so these are skipped by the keyboard.
 */
export function SideArrows({
  count,
  hidden,
  onStep,
}: {
  count: number
  /** Faded and inert, while the image grows in or shrinks away. */
  hidden: boolean
  onStep: (delta: number) => void
}) {
  const arrow = (delta: number, side: string, Icon: typeof ChevronLeft) => (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      inert={hidden}
      onClick={(event) => {
        event.stopPropagation()
        onStep(delta)
      }}
      className={clsx(
        'absolute top-1/2 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-line-control bg-elevated text-secondary shadow-2xl outline-none transition-opacity duration-150 hover:text-primary motion-reduce:transition-none',
        side,
        hidden && 'opacity-0',
      )}
    >
      <Icon className="h-5 w-5" />
    </button>
  )

  if (count < 2) return null

  return (
    <>
      {arrow(-1, 'left-4', ChevronLeft)}
      {arrow(1, 'right-4', ChevronRight)}
    </>
  )
}
