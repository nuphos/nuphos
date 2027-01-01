import { useContext, useEffect } from 'react'

import {
  connectPersonalCredential,
  PERSONAL_CREDENTIALS_CHANGED,
} from '../../../views/settings/personalCredentials'

import { WhyNotOpen } from './ChoiceCard'
import { ConnectCardContext } from './connectCardContext'
import { personalConnectStatus } from './connectCardModel'
import { ConnectHeader, ConnectRow } from './ConnectCardRows'
import { setPersonalOnly } from './personalIdentity'

import type { ConnectRowStatus } from './connectCardModel'
import type { CardAnswerState } from './replyTarget'
import type { PersonalCredentialProvider } from '../../../types'

/**
 * The Connect card of a question naming the member's own credentials: only
 * selecting one in this conversation answers it, never a team binding. One not
 * connected yet signs in here first; once the sign-in lands, the options reload
 * and it is ready to use.
 */
export function PersonalConnectCard({
  toolCallId,
  teamId,
  providers,
  reason,
  state,
}: {
  toolCallId: string
  teamId?: string
  providers: PersonalCredentialProvider[]
  reason: string
  /** Whether the viewer may act on this question now, and if not, why. */
  state: CardAnswerState
}) {
  const credentials = useContext(ConnectCardContext)?.credentials
  const interactive = Boolean(credentials && teamId) && state === 'open'
  const reload = credentials?.onOpen

  // A Bot chat or Inbox card has no picker to reload its options, so the sign-in does.
  useEffect(() => {
    if (!reload) return
    window.addEventListener(PERSONAL_CREDENTIALS_CHANGED, reload)

    return () => window.removeEventListener(PERSONAL_CREDENTIALS_CHANGED, reload)
  }, [reload])
  const statusOf = (provider: PersonalCredentialProvider): ConnectRowStatus =>
    credentials
      ? personalConnectStatus(provider, credentials.value, credentials.options.personalCredentials)
      : 'idle'

  return (
    <div
      data-tool-call-id={toolCallId}
      data-decision-question={reason || undefined}
      className="overflow-hidden rounded-xl surface-raised bg-surface-raised"
    >
      <ConnectHeader providers={providers} reason={reason} />
      <ul>
        {providers.map((provider) => {
          const status = statusOf(provider)

          return (
            <ConnectRow
              key={provider}
              provider={provider}
              status={status}
              interactive={interactive}
              onConnect={() => void connectPersonalCredential(provider, teamId)}
              canAddAnother={provider !== 'robinhood'}
              onUse={() =>
                credentials?.onChange(setPersonalOnly(credentials.value, provider, true))
              }
            />
          )
        })}
      </ul>
      {/* What it connected is its answer, so only a card that connected nothing says why. */}
      {!providers.some((provider) => statusOf(provider) === 'connected') && (
        <WhyNotOpen state={state} className="px-4 pb-3" />
      )}
    </div>
  )
}
