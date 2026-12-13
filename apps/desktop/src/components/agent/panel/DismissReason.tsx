import { useState } from 'react'

import { t } from '../../../i18n'

import { AnswerField } from './AnswerField'

/** The most characters a dismissal's reason may hold: the server refuses a longer one. */
const REASON_LIMIT = 1_000

/** Dismiss's optional reason for the agent: the field with its own Dismiss, which sends it, empty or not. */
export function DismissReason({
  onDismiss,
  onClose,
}: {
  onDismiss: (reason: string) => void
  onClose: () => void
}) {
  const [reason, setReason] = useState('')

  return (
    <AnswerField
      text={reason}
      onText={setReason}
      onSend={onDismiss}
      onClose={onClose}
      label={t('Reason (optional)')}
      maxLength={REASON_LIMIT}
      action={t('Dismiss')}
      optional
    />
  )
}
