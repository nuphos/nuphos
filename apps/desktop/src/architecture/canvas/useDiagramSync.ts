import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n/index.ts'
import { setActiveDiagramId } from '../activeDiagram'

import { mergeDiagram } from './mergeDiagram'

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
  // Someone else's change reached this canvas.
  onRemote: (from: Diagram, to: Diagram) => void
}

/**
 * Saves `sent`, which was edited from `base`. When someone else saved first,
 * replays this client's changes on theirs and saves that instead of overwriting.
 */
async function save(teamId: string, base: Diagram, sent: Diagram) {
  let doc = { ...sent, updatedAt: base.updatedAt }

  for (let attempt = 1; ; attempt++) {
    const { name, nodes, views, updatedAt } = doc

    try {
      const saved = await api.archSaveDiagram(teamId, doc.id, { name, nodes, views, updatedAt })

      return { stored: { ...doc, updatedAt: saved.updatedAt }, merged: attempt > 1 }
    } catch (e) {
      if (attempt === 3 || parseAtlasError(e).code !== 'diagram_conflict') throw e
      doc = mergeDiagram(base, sent, await api.archGetDiagram(teamId, doc.id))
    }
  }
}

export function useDiagramSync({
  teamId,
  initial,
  diagram,
  setDiagram,
  diagramRef,
  onRenameRef,
  dragSnap,
  onRemote,
}: Args) {
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  // The diagram the server already has: the one opened, last reloaded or last saved.
  // Also one whose save failed, so the poll resumes and shows what others changed.
  const savedRef = useRef(diagram)
  // The last document the server is known to have. Its updatedAt goes with a save,
  // and tells the poll about an external edit (e.g. the agent drawing).
  const serverRef = useRef(initial)
  // One save at a time: the server would refuse a second one as stale.
  const savingRef = useRef(false)
  // The edit not yet sent. It goes out after the debounce and the save before
  // it, or, once the canvas has closed, as soon as that save settles.
  const waitingRef = useRef<Diagram | null>(null)
  const closedRef = useRef(false)
  const [settled, setSettled] = useState(0)

  const flush = useCallback(
    function flush() {
      const sent = waitingRef.current

      if (!sent || savingRef.current) return
      waitingRef.current = null
      savingRef.current = true
      save(teamId, serverRef.current, sent)
        .then(({ stored, merged }) => {
          serverRef.current = stored
          savedRef.current = merged ? stored : sent
          // Show what others had changed, under any edit made since this was sent.
          if (merged) {
            onRemote(sent, stored)
            if (waitingRef.current) {
              waitingRef.current = mergeDiagram(sent, waitingRef.current, stored)
            }
            setDiagram((local) => (local === sent ? stored : mergeDiagram(sent, local, stored)))
            // Their rename, unless this client renamed it since sending. A closed
            // canvas stays quiet: reporting the name would bring its tab back.
            const renamed = stored.name !== sent.name && diagramRef.current.name === sent.name

            if (renamed && !closedRef.current) {
              onRenameRef.current?.(stored.name)
            }
          }
          setSaveState('saved')
        })
        .catch((e: unknown) => {
          if (diagramRef.current === sent) savedRef.current = sent
          setSaveState('idle')
          toast.apiError(t('Failed to save diagram'), e)
        })
        .finally(() => {
          savingRef.current = false
          // A closed canvas runs no more effects, so nothing else would send it.
          if (closedRef.current) flush()
          else setSettled((n) => n + 1)
        })
    },
    [teamId, diagramRef, onRenameRef, setDiagram, onRemote],
  )

  // --- autosave (debounced) ------------------------------------------------
  useEffect(() => {
    if (savedRef.current === diagram) {
      waitingRef.current = null

      return
    }
    waitingRef.current = diagram
    setSaveState('saving')
    const timer = setTimeout(flush, 700)

    return () => clearTimeout(timer)
  }, [diagram, settled, flush])

  useEffect(() => {
    closedRef.current = false

    return () => {
      closedRef.current = true
      flush()
    }
  }, [flush])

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
          if (!remote || remote.updatedAt === serverRef.current.updatedAt) return

          serverRef.current = remote
          savedRef.current = remote
          onRemote(local, remote)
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
  }, [teamId, initial.id, diagramRef, dragSnap, onRenameRef, setDiagram, onRemote])

  return saveState
}
