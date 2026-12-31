import { useEffect } from 'react'

import { useStableCallback } from '../hooks/useStableCallback'
import { isImeEscape } from '../lib/imeEscape'

import type { RefObject } from 'react'

/** Escape closes the modal, but only while it is the topmost dialog. */
export function useModalEscape(
  open: boolean,
  onClose: (() => void) | undefined,
  panelRef: RefObject<HTMLElement | null>,
) {
  // Subscribed once per open. A listener added again while its key is being dispatched is
  // skipped, and whatever is behind the dialog then takes the same Escape.
  const dismiss = useStableCallback(() => onClose?.())

  useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      // Tells listeners further out, such as the Settings page, that a dialog takes this Escape,
      // also while a closing dialog is still on top.
      e.preventDefault()
      if (isImeEscape(e)) return
      // A modal opened over this one (a bind dialog, a confirm over Connectors) takes Escape for
      // itself; only the topmost layer closes. Toasts are non-modal alert dialogs and don't count.
      const dialogs = document.querySelectorAll(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"]:not([aria-modal="false"])',
      )
      const topmost = dialogs.item(dialogs.length - 1) as Element | null

      if (topmost && panelRef.current && topmost !== panelRef.current) return
      dismiss()
    }
    document.addEventListener('keydown', onKey)

    return () => document.removeEventListener('keydown', onKey)
  }, [open, dismiss, panelRef])
}
