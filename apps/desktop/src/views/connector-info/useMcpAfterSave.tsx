import { t } from '../../i18n'

import { McpCheckBody, McpCheckFooter } from './McpCheckStep'
import { McpSignInBody, McpSignInFooter } from './McpSignInStep'
import { useMcpConnectionCheck } from './useMcpConnectionCheck'
import { useMcpSignIn } from './useMcpSignIn'

import type { McpServerAuthType, TeamMcpServer } from '../../types/mcp-servers'

/** What follows the form once saved: a sign-in, or a check of the static headers. */
export type McpEditorStep = 'form' | 'signIn' | 'check'

export function stepAfterSave(
  authType: McpServerAuthType | undefined,
  server: TeamMcpServer,
  redirectUri: string | null | undefined,
): McpEditorStep | null {
  if (authType !== 'oauth') return 'check'

  // A backend without a public HTTPS address cannot sign anyone in.
  return server.oauthStatus !== 'connected' && redirectUri !== null ? 'signIn' : null
}

/** What the dialog shows after saving, or null while it shows the form. */
export function useMcpAfterSave({
  teamId,
  saved,
  step,
  open,
  onClose,
  onEdit,
  onEditAdvanced,
}: {
  teamId: string
  saved: TeamMcpServer | null
  step: McpEditorStep
  open: boolean
  onClose: () => void
  onEdit: () => void
  /** Back to the form with Advanced open, where a refused sign-in is fixed. */
  onEditAdvanced: () => void
}) {
  const signInServer = step === 'signIn' ? saved : null
  const checkServer = step === 'check' ? saved : null
  const signIn = useMcpSignIn(teamId, signInServer, open, onClose)
  const checkFailure = useMcpConnectionCheck(teamId, checkServer, open, onClose)

  if (signInServer) {
    return {
      title: t('Sign in to {name}', { name: signInServer.name }),
      description:
        signIn.state.phase === 'ready'
          ? t(
              'The server is saved. Sign in to check that it works. Teammates sign in with their own accounts.',
            )
          : undefined,
      footer: (
        <McpSignInFooter
          state={signIn.state}
          onClose={onClose}
          onStart={() => void signIn.start()}
          onEdit={onEditAdvanced}
        />
      ),
      body: <McpSignInBody teamId={teamId} state={signIn.state} onEnterClientId={onEditAdvanced} />,
    }
  }
  if (!checkServer) return null

  return {
    title: checkServer.name,
    description: t('The server is saved.'),
    footer: (
      <McpCheckFooter failed={checkFailure !== undefined} onClose={onClose} onEdit={onEdit} />
    ),
    body: <McpCheckBody failure={checkFailure} />,
  }
}
