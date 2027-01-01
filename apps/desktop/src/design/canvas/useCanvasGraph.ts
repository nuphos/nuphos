import { NodeChangeset } from '@xyflow/react'
import { useCallback, useInsertionEffect, useMemo, useRef, useState } from 'react'

import { buildFlowEdges, buildFlowNodes } from './graph'
import { boxOf, contentsOf, genId } from './helpers'

import type { DesignFrame, DesignLink, DesignObject, DesignPage } from '../schema'
import type { useDesignHistory } from './useDesignHistory'
import type { Connection, Edge, EdgeChangeset, Node, XYPosition } from '@xyflow/react'
import type { RefObject } from 'react'

type Args = {
  page: DesignPage | undefined
  patchPage: (fn: (p: DesignPage) => DesignPage) => void
  history: ReturnType<typeof useDesignHistory>
  busyRef: RefObject<boolean>
  canEdit: boolean
}

/**
 * ReactFlow owns the live node/edge state so dragging is smooth. The design is
 * the source of truth: nodes are rebuilt from the page whenever it changes for
 * a non-drag reason, and a drag commits its positions back when it stops.
 */
export function useCanvasGraph({ page, patchPage, history, busyRef, canEdit }: Args) {
  // The history object is rebuilt every render; its functions are stable.
  const { record } = history
  const [rfNodes, setRfNodes] = useState<Node[]>([])
  const [rfEdges, setRfEdges] = useState<Edge[]>([])
  const [dragging, setDragging] = useState(false)
  const rfNodesRef = useRef<Node[]>([])

  useInsertionEffect(() => {
    rfNodesRef.current = rfNodes
  })

  // ReactFlow owns selection. Derived through a string key so the set (and the
  // node rebuild that depends on it) only changes when the selection does.
  const selectedKey = rfNodes
    .filter((n) => n.selected)
    .map((n) => n.id)
    .sort((a, b) => a.localeCompare(b))
    .join(',')
  const selectedIds = useMemo<ReadonlySet<string>>(
    () => new Set(selectedKey ? selectedKey.split(',') : []),
    [selectedKey],
  )

  const onLabelChange = useCallback(
    (linkId: string, label: string) => {
      record()
      patchPage((p) => ({
        ...p,
        links: p.links.map((l) => (l.id === linkId ? { ...l, label } : l)),
      }))
    },
    [record, patchPage],
  )

  // Rebuilt during render (not in an effect) so ReactFlow never commits a frame
  // built from the previous page. Left stale while a drag is live: the drag
  // owns the positions until it stops and commits them into the design.
  const buildNodes = useCallback(
    () => (page ? buildFlowNodes(page, selectedIds) : []),
    [page, selectedIds],
  )
  const buildEdges = useCallback(
    () => (page ? buildFlowEdges(page, canEdit ? onLabelChange : undefined) : []),
    [page, canEdit, onLabelChange],
  )
  const [nodeSource, setNodeSource] = useState<(() => Node[]) | null>(null)
  const [edgeSource, setEdgeSource] = useState<(() => Edge[]) | null>(null)

  if (nodeSource !== buildNodes && !dragging) {
    setNodeSource(() => buildNodes)
    setRfNodes(buildNodes())
  }
  if (edgeSource !== buildEdges) {
    setEdgeSource(() => buildEdges)
    setRfEdges(buildEdges())
  }

  const selectedObjects = useMemo(
    () => (page ? page.objects.filter((o) => selectedIds.has(o.id)) : []),
    [page, selectedIds],
  )
  const selectedFrames = useMemo(
    () => selectedObjects.filter((o): o is DesignFrame => o.type === 'frame'),
    [selectedObjects],
  )

  const selectOnly = useCallback((ids: string[]) => {
    const set = new Set(ids)

    setRfNodes((ns) => ns.map((n) => ({ ...n, selected: set.has(n.id) })))
  }, [])

  const placeNodes = useCallback(
    (posById: ReadonlyMap<string, XYPosition>, carried?: ReadonlySet<string>) => {
      patchPage((p) => {
        // Selected nodes move by one step together, so any moved section gives it.
        const lead = p.objects.find((o) => o.type === 'section' && posById.has(o.id))
        const to = lead && posById.get(lead.id)
        const dx = to ? to.x - lead.x : 0
        const dy = to ? to.y - lead.y : 0
        const objects = p.objects.map((o) => {
          const pos = posById.get(o.id)

          if (!pos) return carried?.has(o.id) ? { ...o, x: o.x + dx, y: o.y + dy } : o
          // A shape's node sits at its box corner; a flipped line keeps its own origin.
          if (o.type === 'shape') {
            return {
              ...o,
              x: o.width < 0 ? pos.x - o.width : pos.x,
              y: o.height < 0 ? pos.y - o.height : pos.y,
            }
          }

          return { ...o, x: pos.x, y: pos.y }
        })

        return { ...p, objects }
      })
    },
    [patchPage],
  )

  // A held arrow key is one move: its first keydown records the undo step.
  // What a section carries is settled per set of moved items, not per repeat.
  const keyRepeatRef = useRef(false)
  const keyCarriedRef = useRef({ moved: '', ids: new Set<string>() })
  const onKeyDownCapture = useCallback((e: { repeat: boolean }) => {
    keyRepeatRef.current = e.repeat
  }, [])

  const onNodesChange = useCallback(
    (changes: NodeChangeset<Node>) => {
      setRfNodes((ns) => changes.applyTo(ns))
      // A drag is written on drop. Any other finished move, such as the arrow
      // keys, has no later event, so it is written here.
      const moved = busyRef.current
        ? []
        : changes.getByType('position').filter((c) => c.dragging === false && c.position)

      if (moved.length) {
        const posById = new Map(moved.map((c) => [c.id, c.position!]))
        const ids = new Set(posById.keys())
        const key = [...ids].join()

        if (!keyRepeatRef.current) record()
        // A click while the key is held changes what the repeats move.
        if (!keyRepeatRef.current || key !== keyCarriedRef.current.moved) {
          const inside = page ? contentsOf(page, ids, ids) : []

          keyCarriedRef.current = { moved: key, ids: new Set(inside.map((o) => o.id)) }
        }
        placeNodes(posById, keyCarriedRef.current.ids)
      }
      const removed = changes.getByType('remove').map((c) => c.id)

      if (removed.length === 0) return
      record()
      patchPage((p) => ({
        ...p,
        objects: p.objects.filter((o) => !removed.includes(o.id)),
        links: p.links.filter((l) => !removed.includes(l.source) && !removed.includes(l.target)),
      }))
    },
    [page, record, patchPage, placeNodes, busyRef],
  )

  const onEdgesChange = useCallback(
    (changes: EdgeChangeset<Edge>) => {
      setRfEdges((es) => changes.applyTo(es))
      const removed = changes.getByType('remove').map((c) => c.id)

      if (removed.length === 0) return
      record()
      patchPage((p) => ({ ...p, links: p.links.filter((l) => !removed.includes(l.id)) }))
    },
    [record, patchPage],
  )

  const onConnect = useCallback(
    (conn: Connection) => {
      if (conn.source === conn.target) return
      record()
      patchPage((p) => {
        const frames = new Set(p.objects.filter((o) => o.type === 'frame').map((o) => o.id))

        if (!frames.has(conn.source) || !frames.has(conn.target)) return p
        const link: DesignLink = { id: genId(), source: conn.source, target: conn.target }

        return { ...p, links: [...p.links, link] }
      })
    },
    [record, patchPage],
  )

  const addObjects = useCallback(
    (objects: DesignObject[], links: DesignLink[] = []) => {
      record()
      patchPage((p) => ({
        ...p,
        objects: [...p.objects, ...objects],
        links: [...p.links, ...links],
      }))
      // Select the new objects once they exist as nodes.
      requestAnimationFrame(() => selectOnly(objects.map((o) => o.id)))
    },
    [record, patchPage, selectOnly],
  )

  const deleteSelection = useCallback(() => {
    const ids = [...selectedIds]

    if (ids.length)
      onNodesChange(new NodeChangeset<Node>(ids.map((id) => ({ type: 'remove', id }))))
  }, [selectedIds, onNodesChange])

  // --- drag: a section carries what sits inside it ---------------------------
  const sectionDrag = useRef<{
    origin: { x: number; y: number }
    members: Map<string, { x: number; y: number }>
  } | null>(null)

  const onNodeDragStart = useCallback(
    (_e: unknown, node: Node, dragged: Node[]) => {
      busyRef.current = true
      setDragging(true)

      sectionDrag.current = null
      if (!page) return
      const ids = new Set(dragged.map((n) => n.id))
      const members = new Map<string, { x: number; y: number }>()

      for (const o of contentsOf(page, ids, ids)) {
        const b = boxOf(o)

        members.set(o.id, { x: b.x, y: b.y })
      }
      sectionDrag.current = { origin: { ...node.position }, members }
    },
    [page, busyRef],
  )

  const onNodeDrag = useCallback((_e: unknown, node: Node) => {
    const drag = sectionDrag.current

    if (!drag || drag.members.size === 0) return
    const dx = node.position.x - drag.origin.x
    const dy = node.position.y - drag.origin.y

    setRfNodes((ns) =>
      ns.map((n) => {
        const origin = drag.members.get(n.id)

        return origin ? { ...n, position: { x: origin.x + dx, y: origin.y + dy } } : n
      }),
    )
  }, [])

  const onNodeDragStop = useCallback(
    (_e: unknown, _node: Node, dragged: Node[]) => {
      // Only what the drag moved is written: someone else may have moved the rest meanwhile.
      const moved = new Set([
        ...dragged.map((n) => n.id),
        ...(sectionDrag.current?.members.keys() ?? []),
      ])

      busyRef.current = false
      setDragging(false)
      sectionDrag.current = null
      // The design is untouched until now, so this records where the drag started.
      record()
      placeNodes(
        new Map(rfNodesRef.current.filter((n) => moved.has(n.id)).map((n) => [n.id, n.position])),
      )
    },
    [record, placeNodes, busyRef],
  )

  return {
    rfNodes,
    rfEdges,
    selectedIds,
    selectedObjects,
    selectedFrames,
    selectOnly,
    onNodesChange,
    onEdgesChange,
    onConnect,
    addObjects,
    deleteSelection,
    onNodeDragStart,
    onNodeDrag,
    onNodeDragStop,
    onKeyDownCapture,
  }
}
