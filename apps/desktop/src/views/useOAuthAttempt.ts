import { useLayoutEffect, useRef } from 'react'

/** A dialog can disappear without ever rendering open=false. Invalidate its
 * attempt before the next dialog opens, including when the active team changes. */
export function useOAuthAttempt(
  open: boolean,
  teamId: string,
  cancel?: (teamId: string) => Promise<unknown>,
) {
  const pending = useRef<symbol | null>(null)

  useLayoutEffect(() => {
    if (!open) return

    return () => {
      if (pending.current === null) return
      pending.current = null
      void cancel?.(teamId).catch(() => undefined)
    }
  }, [open, teamId, cancel])

  return function begin() {
    const attempt = Symbol('OAuth attempt')

    pending.current = attempt

    return function finish() {
      if (pending.current !== attempt) return false
      pending.current = null

      return true
    }
  }
}
