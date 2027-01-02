import { useEffect } from 'react'

import { isMac } from '../lib/platform'

import type { RefObject } from 'react'

const tabSurface = (element: Element | null) =>
  element?.closest('[data-workspace-focus-surface="tab"]') ?? null

/** ⌘F for the one transcript on screen that keyboard input belongs to: opens its find and focuses it. */
export function useFindShortcut(
  rootRef: RefObject<HTMLElement | null>,
  inputRef: RefObject<HTMLInputElement | null>,
  /** Whether `rootRef` is in the pane keyboard input currently belongs to. */
  active: boolean,
  setOpen: (open: true) => void,
) {
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      // Ctrl+F on macOS is forward-char in text fields.
      if (!(isMac ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey) return
      // An editor that handles ⌘F itself (YAML, query consoles) keeps it.
      if (event.key.toLowerCase() !== 'f' || event.defaultPrevented) return
      const root = rootRef.current
      const box = root?.getBoundingClientRect()

      if (!root || !box) return
      // So does anything focused in another workspace tab beside the transcript.
      if (tabSurface(document.activeElement) !== tabSurface(root)) return
      // Only when the transcript is what is on screen: not hidden behind
      // Settings or an expanded dock, and not covered by a modal.
      const centre = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)

      if (!root.contains(centre)) return
      event.preventDefault()
      setOpen(true)
      inputRef.current?.focus()
      inputRef.current?.select()
    }

    window.addEventListener('keydown', onKeyDown)

    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, rootRef, inputRef, setOpen])
}
