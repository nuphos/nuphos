import { useCallback, useMemo, useRef, useState } from 'react'

import { rebasePages } from '../designOps'

import type { Design, DesignPage } from '../schema'
import type { Dispatch, RefObject, SetStateAction } from 'react'

const LIMIT = 100

/** Undo/redo over the pages; the name and the rest of the document are not history. */
export function useDesignHistory(
  designRef: RefObject<Design>,
  setDesign: Dispatch<SetStateAction<Design>>,
  canEdit: boolean,
) {
  // The stacks live in refs so no state updater has to reach into another;
  // the two booleans are what the toolbar renders.
  const pastRef = useRef<DesignPage[][]>([])
  const futureRef = useRef<DesignPage[][]>([])
  const [depth, setDepth] = useState({ canUndo: false, canRedo: false })

  const sync = useCallback(() => {
    setDepth({ canUndo: pastRef.current.length > 0, canRedo: futureRef.current.length > 0 })
  }, [])

  const push = useCallback(
    (snapshot: DesignPage[]) => {
      // Nothing of a Viewer's to undo, and undoing past a teammate's edit would save.
      if (!canEdit) return
      pastRef.current = [...pastRef.current, snapshot].slice(-LIMIT)
      futureRef.current = []
      sync()
    },
    [canEdit, sync],
  )

  const record = useCallback(() => push(designRef.current.pages), [designRef, push])

  // Someone else's change reached the canvas. Every step gets it too, so undo
  // and redo take back only what was done here.
  const rebase = useCallback((from: Design, to: Design) => {
    const onto = (pages: DesignPage[]) => rebasePages(pages, from, to)

    pastRef.current = pastRef.current.map(onto)
    futureRef.current = futureRef.current.map(onto)
  }, [])

  // The history outlives a downgrade to Viewer, and ⌘Z still reaches these two.
  const undo = useCallback(() => {
    const prev = pastRef.current.at(-1)

    if (!canEdit || !prev) return
    pastRef.current = pastRef.current.slice(0, -1)
    futureRef.current = [designRef.current.pages, ...futureRef.current]
    setDesign((d) => ({ ...d, pages: prev }))
    sync()
  }, [canEdit, designRef, setDesign, sync])

  const redo = useCallback(() => {
    const next = futureRef.current[0]

    if (!canEdit || !next) return
    futureRef.current = futureRef.current.slice(1)
    pastRef.current = [...pastRef.current, designRef.current.pages]
    setDesign((d) => ({ ...d, pages: next }))
    sync()
  }, [canEdit, designRef, setDesign, sync])

  return useMemo(
    () => ({ ...depth, record, rebase, undo, redo }),
    [depth, record, rebase, undo, redo],
  )
}
