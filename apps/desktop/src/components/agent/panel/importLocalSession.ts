import { useCallback, useState } from 'react'

import { api } from '../../../api'
import { t } from '../../../i18n/index.ts'
import { toast } from '../../ui/toast'

import type { LocalAgentSessionInfo } from '../../../api'
import type { PermissionMode } from '../../../lib/permissionMode'
import type { RuntimeInstance } from '../../../types/runtime'

/**
 * Continue a Claude Code / Codex session from this computer on a team agent:
 * the local log's turns become the new conversation's transcript, and the agent
 * picks them up as its own prior context on the first message.
 *
 * Returns undefined when there is nothing to import onto — no workspace, or no
 * agent selected for the next conversation — so the menu can fall back to
 * attaching the log as a file.
 */
export function useLocalSessionImport(args: {
  teamId?: string
  runtime?: RuntimeInstance | null
  permissionMode: PermissionMode
  openConversation: (sessionId: string, titleHint?: string) => Promise<void>
}): {
  importSession: ((session: LocalAgentSessionInfo, withChildren?: boolean) => void) | undefined
  importing: boolean
} {
  const { teamId, runtime, permissionMode, openConversation } = args
  const [importing, setImporting] = useState(false)

  const importSession = useCallback(
    (session: LocalAgentSessionInfo, withChildren?: boolean) => {
      if (!teamId || !runtime) return
      setImporting(true)
      api
        .agentImportLocalSession({
          source: session.source,
          id: session.id,
          teamId,
          runtimeId: runtime.id,
          agentRuntime: runtime.provider,
          permissionMode,
          withChildren,
        })
        .then(async (result) => {
          const messages =
            result.dropped > 0
              ? t('{count} messages · {dropped} older turns left out', {
                  count: result.messageCount,
                  dropped: result.dropped,
                })
              : t('{count} messages', { count: result.messageCount })

          const details = [messages]

          if (result.children === 1) details.push(t('1 side session nested under it'))
          else if (result.children > 1)
            details.push(t('{count} side sessions nested under it', { count: result.children }))
          if (result.failed === 1) details.push(t('1 side session could not be imported'))
          else if (result.failed > 1)
            details.push(t('{count} side sessions could not be imported', { count: result.failed }))
          toast.success(t('Imported into {name}', { name: runtime.label }), details.join(' · '))
          await openConversation(result.sessionId, result.title)
        })
        .catch((err: unknown) => {
          toast.apiError(t('Could not import this session'), err)
        })
        .finally(() => setImporting(false))
    },
    [openConversation, permissionMode, runtime, teamId],
  )

  return { importSession: teamId && runtime ? importSession : undefined, importing }
}
