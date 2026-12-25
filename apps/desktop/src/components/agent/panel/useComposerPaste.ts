import { useLayoutEffect, useRef, useState } from 'react'

import { useStableCallback } from '../../../hooks/useStableCallback'

import { clipboardFiles, saveClipboardFiles } from './composerClipboard'
import { insertChipIntoEditor } from './composerSerialize'

import type { ComposerState } from './useComposerState'

type Paste = {
  id: number
  file: File
  marker?: HTMLElement
  status: 'pending' | 'failed'
  paths?: string[]
}

export function useComposerPaste(
  state: ComposerState,
  draftKey: string | undefined,
  readOnly: boolean,
  attach: (paths: string[], marker?: HTMLElement) => void,
  send: (mode?: 'queue') => void,
) {
  // Clipboard reads can finish out of order. Commit them in paste order so
  // image numbers stay aligned with the files sent to the model.
  const pending = useRef<Paste[]>([])
  const nextId = useRef(0)
  const deferred = useRef<{ mode?: 'queue' } | null>(null)
  const [items, setItems] = useState<{ id: number; name: string; status: Paste['status'] }[]>([])

  function refresh() {
    setItems(pending.current.map(({ id, file, status }) => ({ id, name: file.name, status })))
  }
  const [waiting, setWaiting] = useState(false)
  const attachCurrent = useStableCallback(attach)
  const sendCurrent = useStableCallback(send)

  // Read-only mode unmounts the editor just like a draft switch. Never
  // carry a deferred send into a replacement editor.
  useLayoutEffect(() => {
    return () => {
      setItems([])
      setWaiting(false)
      deferred.current = null
      for (const item of pending.current) item.marker?.remove()
      pending.current = []
    }
  }, [draftKey, readOnly])

  function cancelSend() {
    deferred.current = null
    setWaiting(false)
  }

  function defer(mode?: 'queue') {
    if (!pending.current.length) return false
    if (!pending.current.some((item) => item.status === 'failed')) {
      deferred.current ??= { mode }
      setWaiting(true)
    }

    return true
  }

  function drain() {
    while (pending.current.length) {
      const item = pending.current[0]
      const paths = item.paths

      if (!paths) break
      pending.current.shift()

      if (item.marker && !state.ref.current?.contains(item.marker)) {
        cancelSend()
        continue
      }
      attachCurrent(paths, item.marker)
    }
    refresh()
    const intent = deferred.current

    if (intent && !pending.current.length) {
      cancelSend()
      sendCurrent(intent.mode)
    }
  }

  async function prepare(item: Paste) {
    try {
      const paths = await saveClipboardFiles([item.file])

      if (!pending.current.includes(item)) return
      if (!paths.length) throw new Error('No attachment saved')
      item.paths = paths
    } catch {
      if (!pending.current.includes(item)) return
      item.status = 'failed'
      cancelSend()
    }
    drain()
  }

  function paste(data: DataTransfer) {
    const editor = state.ref.current

    if (!editor) return
    cancelSend()
    for (const file of clipboardFiles(data)) {
      const item: Paste = { id: nextId.current++, file, status: 'pending' }

      if (file.type.startsWith('image/')) {
        const marker = document.createElement('span')

        marker.contentEditable = 'false'
        marker.dataset.pendingImage = ''
        marker.className = 'atlas-mention'
        marker.textContent = '…'
        insertChipIntoEditor(editor, marker)
        item.marker = marker
        state.syncEmpty()
      }
      pending.current.push(item)
      void prepare(item)
    }
    refresh()
  }

  function remove(id: number) {
    cancelSend()
    const item = pending.current.find((entry) => entry.id === id)

    item?.marker?.remove()
    pending.current = pending.current.filter((entry) => entry.id !== id)
    state.syncEmpty()
    drain()
  }

  function retry(id: number) {
    const item = pending.current.find((entry) => entry.id === id)

    if (item?.status !== 'failed') return
    item.status = 'pending'
    refresh()
    void prepare(item)
  }

  function edited() {
    if (!pending.current.length) return
    cancelSend()
    for (const item of pending.current) {
      if (item.marker && !state.ref.current?.contains(item.marker)) remove(item.id)
    }
  }

  return {
    items,
    hasPending: () => pending.current.length > 0,
    failed: items.some((item) => item.status === 'failed'),
    waiting,
    defer,
    paste,
    remove,
    retry,
    edited,
    cancelSend,
  }
}
