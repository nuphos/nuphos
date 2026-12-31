import { useContext, useEffect } from 'react'

import { WorkspaceTabContext } from '../../../hooks/useWorkspaceTab.ts'
import { refreshSessionReader, registerSessionReader } from '../../../lib/agentUnreadSessions.ts'

// Two panes can show the same session. Keep each registration independent.
const visibleReaders = new Set<{ sessionId: string }>()

function reportVisibleSessions() {
  const ids = [...visibleReaders].map((reader) => reader.sessionId)

  void window.api.agentSetVisibleSessions(ids).catch(() => {
    // Best effort during window teardown. Never block read receipts.
  })
}

/** Mounted main-pane conversations are visible without a workspace tab provider.
 * Keep-alive workspace tabs still require their explicit active flag.
 * One on screen but not `caughtUp`, opened above its newest messages, stays unread. */
export function useConversationRead(sessionId: string, visible: boolean, caughtUp = true) {
  const workspaceTab = useContext(WorkspaceTabContext)
  const onScreen = visible && (workspaceTab?.isActive ?? true)

  useEffect(() => {
    if (!onScreen || !sessionId) return
    const isReading = () => caughtUp && document.visibilityState !== 'hidden' && document.hasFocus()
    const unregister = registerSessionReader(sessionId, isReading)
    const reader = { sessionId }
    const syncVisibility = () => {
      if (document.visibilityState === 'hidden') visibleReaders.delete(reader)
      else visibleReaders.add(reader)
      reportVisibleSessions()
    }
    const markIfFocused = () => refreshSessionReader(sessionId)

    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    window.addEventListener('focus', markIfFocused)
    document.addEventListener('visibilitychange', markIfFocused)

    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      visibleReaders.delete(reader)
      reportVisibleSessions()
      unregister()
      window.removeEventListener('focus', markIfFocused)
      document.removeEventListener('visibilitychange', markIfFocused)
    }
  }, [onScreen, sessionId, caughtUp])
}
