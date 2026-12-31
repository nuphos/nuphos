import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n/index.ts'
import { setActiveDiagramId } from '../activeDiagram'

import type { Snapshot } from './helpers'
import type { Diagram } from '../schema'
import type { Dispatch, RefObject, SetStateAction } from 'react'

type Args = {
  teamId: string
  initial: Diagram
  diagram: Diagram
  setDiagram: Dispatch<SetStateAction<Diagram>>
  diagramRef: RefObject<Diagram>
  onRenameRef: RefObject<((name: string) => void) | undefined>
  dragSnap: RefObject<Snapshot | null>
}

export function useDiagramSync({
  teamId,
  initial,
  diagram,
  setDiagram,
  diagramRef,
  onRenameRef,
  dragSnap,
}: Args) {
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  // The diagram the server already has: the one opened, last reloaded or last saved.
  // Also one whose save failed, so the poll resumes and shows what others changed.
  const savedRef = useRef(diagram)
  // Its updatedAt, so the poll can tell an external edit (e.g. the agent drawing).
  const baselineUpdatedAt = useRef(initial.updatedAt)

  // --- autosave (debounced) ------------------------------------------------
  useEffect(() => {
    if (savedRef.current === diagram) return
    setSaveState('saving')
    const timer = setTimeout(() => {
      api
        .archSaveDiagram(teamId, diagram.id, {
          name: diagram.name,
          nodes: diagram.nodes,
          views: diagram.views,
        })
        .then((saved) => {
          baselineUpdatedAt.current = saved.updatedAt
          // An edit made since this was sent is still waiting for its own save.
          if (diagramRef.current !== diagram) return
          savedRef.current = diagram
          setSaveState('saved')
        })
        .catch((e: unknown) => {
          if (diagramRef.current === diagram) savedRef.current = diagram
          setSaveState('idle')
          toast.apiError(t('Failed to save diagram'), e)
        })
    }, 700)

    return () => clearTimeout(timer)
  }, [diagram, teamId, diagramRef])

  // Report the loaded diagram's name up so the breadcrumb is correct even when
  // we arrived via a deep link (which carries only the id, with a placeholder
  // name) rather than by clicking a row in the list.
  useEffect(() => {
    onRenameRef.current?.(initial.name)
  }, [initial.id, initial.name, onRenameRef])

  // --- track open diagram + reflect external edits (agent drawing) ----------
  useEffect(() => {
    setActiveDiagramId(initial.id)
    const iv = setInterval(() => {
      const local = diagramRef.current

      // Reload only over a saved diagram and outside a drag: a reload replaces it.
      if (local !== savedRef.current || dragSnap.current) return
      api
        .archGetDiagram(teamId, initial.id)
        .then((remote) => {
          // Edited while the read was out: the answer is older than the edit.
          if (diagramRef.current !== local || dragSnap.current) return
          if (!remote || remote.updatedAt === baselineUpdatedAt.current) return

          baselineUpdatedAt.current = remote.updatedAt
          savedRef.current = remote
          setDiagram(remote)
          // An agent rename arrives via the poll, not local input — keep the
          // breadcrumb/list label (owned by the parent) in sync.
          if (remote.name !== local.name) onRenameRef.current?.(remote.name)
        })
        .catch(() => {})
    }, 1500)

    return () => {
      clearInterval(iv)
      setActiveDiagramId(null)
    }
  }, [teamId, initial.id, diagramRef, dragSnap, onRenameRef, setDiagram])

  return saveState
}
