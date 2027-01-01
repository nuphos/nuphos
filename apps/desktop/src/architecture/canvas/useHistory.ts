import { useCallback, useEffect, useState } from 'react'

import { snap } from './helpers'
import { mergeDiagram, withoutDeleted } from './mergeDiagram'

import type { Snapshot } from './helpers'
import type { Diagram } from '../schema'
import type { Dispatch, RefObject, SetStateAction } from 'react'

const edgesOf = (d: Diagram, viewId: string) => d.views.find((v) => v.id === viewId)?.edges ?? []

/**
 * What someone else deleted goes from a step before it is merged: the step is
 * older than `from`, and undoing a move must not bring the node back.
 */
const prune = (s: Snapshot, from: Diagram, to: Diagram): Snapshot => ({
  ...s,
  nodes: withoutDeleted(s.nodes, from.nodes, to.nodes),
  views: withoutDeleted(s.views, from.views, to.views).map((view) => ({
    ...view,
    edges: withoutDeleted(view.edges, edgesOf(from, view.id), edgesOf(to, view.id)),
  })),
})

export function useHistory(
  diagramRef: RefObject<Diagram>,
  setDiagram: Dispatch<SetStateAction<Diagram>>,
  canEdit: boolean,
) {
  const [past, setPast] = useState<Snapshot[]>([])
  const [future, setFuture] = useState<Snapshot[]>([])

  const record = useCallback(() => {
    setPast((p) => [...p, snap(diagramRef.current)].slice(-50))
    setFuture([])
  }, [diagramRef])

  // Someone else's change took the diagram from `from` to `to`. Every step gets
  // it too, so undo and redo take back only what was done here.
  const rebase = useCallback((from: Diagram, to: Diagram) => {
    const onto = (s: Snapshot) => snap(mergeDiagram(from, { ...from, ...prune(s, from, to) }, to))

    setPast((p) => p.map(onto))
    setFuture((f) => f.map(onto))
  }, [])

  // The history outlives a downgrade to Viewer, and ⌘Z still reaches these two.
  const undo = useCallback(() => {
    if (!canEdit) return
    setPast((p) => {
      if (p.length === 0) return p
      const prev = p[p.length - 1]

      setFuture((f) => [snap(diagramRef.current), ...f])
      setDiagram((d) => ({ ...d, ...prev }))

      return p.slice(0, -1)
    })
  }, [canEdit, diagramRef, setDiagram])

  const redo = useCallback(() => {
    if (!canEdit) return
    setFuture((f) => {
      if (f.length === 0) return f
      const next = f[0]

      setPast((p) => [...p, snap(diagramRef.current)])
      setDiagram((d) => ({ ...d, ...next }))

      return f.slice(1)
    })
  }, [canEdit, diagramRef, setDiagram])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Let text fields (name/label/url inputs, kind select) keep their native
      // undo/redo instead of hijacking it for the canvas.
      const target = e.target as HTMLElement | null

      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (!(e.metaKey || e.ctrlKey)) return
      if (e.key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
      } else if ((e.key === 'z' && e.shiftKey) || e.key === 'y') {
        e.preventDefault()
        redo()
      }
    }

    window.addEventListener('keydown', onKey)

    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo])

  return { past, future, record, rebase, undo, redo }
}
