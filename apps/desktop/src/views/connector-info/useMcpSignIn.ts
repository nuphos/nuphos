import { useEffect, useRef, useState } from 'react'

import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import {
  customMcpCallbackFailureReason,
  customMcpFixedInServerForm,
} from '../settings/customMcpSignInError'
import { connectCustomMcpServer, CUSTOM_MCP_OAUTH_CHANGED } from '../settings/personalCredentials'

import type { PersonalCredentialDeepLinkPayload } from '../../types'
import type { TeamMcpServer } from '../../types/mcp-servers'

export type McpSignInState =
  | { phase: 'ready' }
  | { phase: 'waiting' }
  | { phase: 'failed'; reason?: string; redirectUri?: string; fixInForm?: boolean }

/** The browser sign-in that follows saving a server. `server` is null until there is one, and a
 *  closed dialog stops waiting, so whatever the browser does next is announced as usual. */
export function useMcpSignIn(
  teamId: string,
  server: TeamMcpServer | null,
  open: boolean,
  onSignedIn: () => void,
) {
  const [state, setState] = useState<McpSignInState>({ phase: 'ready' })
  // Bumped whenever an attempt stops mattering, so its late answer is ignored.
  const attempt = useRef(0)
  const serverId = server?.id
  const name = server?.name
  const listening = open && serverId !== undefined && state.phase !== 'ready'

  useEffect(
    () => () => {
      attempt.current += 1
      setState({ phase: 'ready' })
    },
    [serverId],
  )

  useEffect(() => {
    if (!open) attempt.current += 1
  }, [open])

  useEffect(() => {
    if (!listening) return
    const onOAuthEvent = (raw: Event) => {
      const detail = (raw as CustomEvent<PersonalCredentialDeepLinkPayload>).detail

      // A callback from an older backend does not say which server a refusal was for.
      if (detail.serverId && detail.serverId.toLowerCase() !== serverId.toLowerCase()) return
      raw.preventDefault()
      attempt.current += 1
      if (detail.error) {
        setState({
          phase: 'failed',
          reason: customMcpCallbackFailureReason(detail.error, detail.reason),
          fixInForm: customMcpFixedInServerForm(detail.error),
        })

        return
      }
      toast.success(t('Signed in to {name}', { name: name ?? '' }))
      onSignedIn()
    }

    window.addEventListener(CUSTOM_MCP_OAUTH_CHANGED, onOAuthEvent)

    return () => window.removeEventListener(CUSTOM_MCP_OAUTH_CHANGED, onOAuthEvent)
  }, [listening, serverId, name, onSignedIn])

  async function start() {
    if (serverId === undefined) return
    attempt.current += 1
    const mine = attempt.current
    const cancelled = () => mine !== attempt.current

    setState({ phase: 'waiting' })
    const result = await connectCustomMcpServer(teamId, serverId, { silent: true, cancelled })

    if (result.ok || cancelled()) return
    setState({
      phase: 'failed',
      // The dialog shows the redirect URL in its own field, so it takes the wording without it.
      reason: result.registration?.description ?? result.reason,
      redirectUri: result.registration?.redirectUri,
      fixInForm: customMcpFixedInServerForm(result.code),
    })
  }

  return { state, start }
}
