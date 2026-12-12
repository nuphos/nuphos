import { useEffect, useEffectEvent, useState } from 'react'

import type { PageZoomStep } from '../../../api/window-shell'

/** An image still loading by then gets its bar anyway, and appears without the grow. */
const LANDING_MS = 1000

/** One open of the viewer: the focused thumbnail it grew from, and whether it stepped away. */
export type Visit = { open: boolean; id: number; from: Element | null; moved: boolean }

/**
 * Whether the image a visit opened on is still growing out of its thumbnail, so
 * the bar waits. One that has not loaded by `LANDING_MS` appears without the grow.
 */
export function useGrowing(visit: Visit, still: boolean) {
  /** The visit whose opening image has landed. */
  const [landed, setLanded] = useState(0)
  const growing = visit.open && still && !visit.moved && landed !== visit.id

  useEffect(() => {
    if (!growing) return
    const id = visit.id
    const timer = setTimeout(() => setLanded(id), LANDING_MS)

    return () => clearTimeout(timer)
  }, [growing, visit.id])

  return { growing, land: () => setLanded(visit.id) }
}

/** While `claimed`, ⌘/Ctrl with = − 0 come to `onKey` instead of zooming the window. */
export function useClaimPageZoomKeys(claimed: boolean, onKey: (step: PageZoomStep) => void) {
  const press = useEffectEvent(onKey)

  useEffect(() => {
    if (!claimed) return
    // Missing outside Electron, as in component tests.
    const shell = window.api as Partial<Window['api']> | undefined

    return shell?.claimPageZoomKeys?.((step) => press(step))
  }, [claimed])
}

/** Counts opens and keeps the last image on screen while the popup fades out. */
export function useViewerVisit(index: number | null) {
  const [shown, setShown] = useState(0)
  const [visit, setVisit] = useState<Visit>({ open: false, id: 0, from: null, moved: false })
  const open = index !== null

  if (open !== visit.open) {
    setVisit(
      open
        ? { open, id: visit.id + 1, from: document.activeElement, moved: false }
        : { ...visit, open },
    )
  } else if (open && index !== shown && !visit.moved) setVisit({ ...visit, moved: true })
  if (index !== null && index !== shown) setShown(index)

  return { shown, visit }
}
