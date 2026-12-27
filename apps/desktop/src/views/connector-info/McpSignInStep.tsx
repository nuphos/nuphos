import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

import { Button } from '../../components/ui/button'
import { t } from '../../i18n'
import { queryClient } from '../../lib/query/client'
import { mcpOAuthCallbackQuery } from '../../lib/query/mcp-servers'
import { CopyableValue } from '../bind-account/shared'

import type { McpSignInState } from './useMcpSignIn'

export function McpSignInBody({
  teamId,
  state,
  onEnterClientId,
}: {
  teamId: string
  state: McpSignInState
  onEnterClientId: () => void
}) {
  const { data: redirectUri } = useQuery(mcpOAuthCallbackQuery(teamId), queryClient)

  if (state.phase === 'failed') {
    return (
      <div className="space-y-3 px-5 py-4">
        <p
          role="alert"
          className="break-words rounded-lg border border-status-danger/30 bg-status-danger/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-main"
        >
          {state.reason ?? t('Sign-in didn’t finish.')}
        </p>
        {state.redirectUri && (
          <>
            <CopyableValue value={state.redirectUri} wrap />
            <button
              type="button"
              onClick={onEnterClientId}
              className="text-left text-[12px] text-link hover:underline"
            >
              {t('If you got a Client ID instead, enter it under Advanced.')}
            </button>
          </>
        )}
      </div>
    )
  }
  if (state.phase === 'waiting') {
    return (
      <div className="space-y-3 px-5 py-4">
        <p role="status" className="flex items-center gap-2 text-[13px] text-main">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-tertiary" aria-hidden="true" />
          {t('Finish signing in in your browser…')}
        </p>
        {redirectUri && (
          <>
            <p className="text-[12.5px] leading-relaxed text-secondary">
              {t(
                'Did the page show an error about the redirect URL? Add this one to the server’s allowed list, then try again.',
              )}
            </p>
            <CopyableValue value={redirectUri} wrap />
          </>
        )}
      </div>
    )
  }
  if (!redirectUri) return null

  return (
    <div className="space-y-2 px-5 py-4">
      <div className="text-[13px] font-medium text-main">{t('Before you continue')}</div>
      <p className="text-[12.5px] leading-relaxed text-secondary">
        {t('If the server only accepts listed redirect URLs, add this one first.')}
      </p>
      <CopyableValue value={redirectUri} wrap />
    </div>
  )
}

export function McpSignInFooter({
  state,
  onClose,
  onStart,
  onEdit,
}: {
  state: McpSignInState
  onClose: () => void
  onStart: () => void
  onEdit: () => void
}) {
  const labels = {
    ready: [t('Later'), t('Sign in')],
    waiting: [t('Cancel'), t('Open the page again')],
    failed: [t('Close'), t('Try again')],
  }[state.phase]

  return (
    <div className="flex items-center justify-end gap-2 px-5 py-3">
      <Button type="button" variant="secondary" size="sm" onClick={onClose}>
        {labels[0]}
      </Button>
      {state.phase === 'failed' && state.fixInForm ? (
        // Trying again fails the same way until the server's settings change.
        <Button type="button" variant="primary" size="sm" onClick={onEdit}>
          {t('Edit server')}
        </Button>
      ) : (
        <Button type="button" variant="primary" size="sm" onClick={onStart}>
          {labels[1]}
        </Button>
      )}
    </div>
  )
}
