import { useState } from 'react'

import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { INLINE_LINK } from '../../components/ui/inline-link'
import { toast } from '../../components/ui/toast'
import { useTeamRole } from '../../hooks/useTeamRole'
import { t } from '../../i18n'
import { isTeamScoped } from '../../types'
import { needsTeamGoogleClient } from '../settings/googleClient'
import { GOOGLE_CLIENT_GUIDE_URL } from '../settings/GoogleOAuthClientCard'
import { PersonalAccountLines } from '../settings/PersonalAccountLines'
import {
  canConnectAnotherAccount,
  credentialsFor,
  disconnectCopy,
} from '../settings/personalAccounts'
import { connectPersonalCredential, nameOf } from '../settings/personalCredentials'
import { useAdminName } from '../settings/useAdminName'

import { usePersonalCredentials } from './use-personal-credentials'

import type { PersonalCredential, PersonalCredentialProvider, TeamGoogleClient } from '../../types'

/** A Google account waits for the team's OAuth client: admins can add it, everyone else asks one. */
function GoogleClientHint({
  teamId,
  onOpenTeamSettings,
}: {
  teamId: string
  onOpenTeamSettings: () => void
}) {
  const role = useTeamRole(teamId)
  const isAdmin = role === 'ADMINISTRATOR'
  const admin = useAdminName(teamId, role !== undefined && !isAdmin)

  return (
    <p className="mt-1 text-[12px] text-secondary">
      {admin
        ? t('Needs a Google OAuth client. Ask {name} to add one in Team settings.', { name: admin })
        : t('Needs a Google OAuth client in Team settings.')}{' '}
      <button
        type="button"
        className={INLINE_LINK}
        onClick={() => void api.appOpenExternal(GOOGLE_CLIENT_GUIDE_URL)}
      >
        {t('Setup guide')}
      </button>
      {isAdmin && (
        <>
          {' · '}
          <button type="button" className={INLINE_LINK} onClick={onOpenTeamSettings}>
            {t('Open Team settings')}
          </button>
        </>
      )}
    </p>
  )
}

function disconnectDescription(
  account: PersonalCredential | null,
  client: TeamGoogleClient | null,
): string | undefined {
  if (!account) return undefined

  switch (disconnectCopy(account.provider, client)) {
    case 'account':
      return t(
        '{login} is disconnected and its grant is revoked at the provider. Your other accounts stay connected. Bots and tasks that used {login} may need to pick another account.',
        { login: account.login },
      )
    case 'google':
      return t(
        'Bots and tasks lose access to {name} through {login}. Your other accounts stay connected. Google revokes the grant when you disconnect the last Google service for this account in this team.',
        { login: account.login, name: nameOf(account.provider) },
      )
    case 'neutral':
      return t('{login} is disconnected. Bots and tasks that used it lose access.', {
        login: account.login,
      })
  }
}

/** Manage the member's accounts for one service, each with its own Disconnect. */
export function PersonalAccountManager({
  teamId,
  provider,
  onOpenTeamSettings,
}: {
  teamId: string
  provider: PersonalCredentialProvider
  onOpenTeamSettings: () => void
}) {
  const { credentials, googleClient, refresh } = usePersonalCredentials(teamId)
  const [busy, setBusy] = useState(false)
  const [disconnecting, setDisconnecting] = useState<PersonalCredential | null>(null)
  const name = nameOf(provider)
  const accounts = credentialsFor(credentials, provider, teamId)
  const needsTeamClient = accounts.length === 0 && needsTeamGoogleClient(provider, googleClient)

  async function connect() {
    setBusy(true)
    try {
      await connectPersonalCredential(provider, teamId)
    } finally {
      setBusy(false)
    }
  }

  async function disconnect({ id }: PersonalCredential) {
    let removedId: string | undefined

    setBusy(true)
    try {
      await api.atlasDeletePersonalCredential(
        provider,
        isTeamScoped(provider) ? teamId : undefined,
        id,
      )
      removedId = id
      toast.success(t('{name} disconnected', { name }))
    } catch (err) {
      toast.apiError(t('Could not disconnect {name}', { name }), err)
    } finally {
      await refresh(removedId).finally(() => setBusy(false))
    }
  }

  return (
    <div>
      {accounts.length === 0 ? (
        <Button
          type="button"
          size="sm"
          disabled={busy || needsTeamClient}
          onClick={() => void connect()}
        >
          {t('Connect')}
        </Button>
      ) : (
        <PersonalAccountLines
          accounts={accounts}
          busy={busy}
          canAddMore={canConnectAnotherAccount(provider, googleClient)}
          onDisconnect={setDisconnecting}
          onReconnect={() => void connect()}
          onConnectAnother={() => void connect()}
        />
      )}
      {needsTeamClient && (
        <GoogleClientHint teamId={teamId} onOpenTeamSettings={onOpenTeamSettings} />
      )}
      {provider === 'robinhood' && (
        <p className="mt-2.5 text-[12px] leading-relaxed text-secondary">
          {t(
            "Robinhood's Trade approvals are off by default. Turn them on in the Robinhood app so every order needs your confirmation there.",
          )}
        </p>
      )}
      <ConfirmDialog
        open={disconnecting !== null}
        title={t('Disconnect {name}', { name })}
        description={disconnectDescription(disconnecting, googleClient)}
        confirmLabel={t('Disconnect')}
        destructive
        onConfirm={() => (disconnecting ? disconnect(disconnecting) : undefined)}
        onClose={() => setDisconnecting(null)}
      />
    </div>
  )
}
