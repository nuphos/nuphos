import { Lock } from 'lucide-react'

import { t } from '../../../i18n'

import type { CardAnswerState } from './replyTarget'

/** A saved or closed request: one line, no field. */
export function SecretDone({
  toolCallId,
  name,
  saved,
  forConnector,
  inVault,
}: {
  toolCallId: string
  name: string
  saved: boolean
  forConnector?: true
  /** Also saved to the person's Vault, as far as this card saw. */
  inVault: boolean
}) {
  let line = t('This request is closed. Ask for the secret again in the chat.')

  if (saved) line = forConnector ? t('Sealed for the connector.') : t('Saved on the runtime.')
  if (inVault) line = t('Saved on the runtime and in your Vault.')

  return (
    <div data-tool-call-id={toolCallId} className="text-[12px] text-tertiary">
      <Lock className="mr-1.5 inline size-3.5 align-[-2px]" aria-hidden />
      <span className="mr-1.5 font-mono">{name}</span>
      {line}
    </div>
  )
}

/** Why the value can't be sent right now, and what makes it possible. */
export function SecretBlocked({ state }: { state: CardAnswerState | 'notOwner' }) {
  const why = {
    open: null,
    notOwner: t('Only the owner of this conversation can provide this secret.'),
    offline: t(
      "The runtime isn't reachable. Wake or reconnect the computer it runs on to send this.",
    ),
    loading: null,
    // A closed request shows as one line instead.
    closed: null,
  }[state]

  return why && <div className="mt-1.5 text-[11.5px] text-tertiary">{why}</div>
}
