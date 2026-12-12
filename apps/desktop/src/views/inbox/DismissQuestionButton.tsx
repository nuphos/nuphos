import { useState } from 'react'

import { DismissReason } from '../../components/agent/panel/DismissReason'
import { t } from '../../i18n'

import { dismissQuestion } from './dismissQuestion'

/** Withdraws the open question of a card that has no "Dismiss" of its own, asking for a reason first. */
export function DismissQuestionButton({
  teamId,
  sessionId,
  requestId,
}: {
  teamId: string
  sessionId: string
  requestId: string
}) {
  const [asking, setAsking] = useState(false)
  const [dismissing, setDismissing] = useState(false)

  return (
    <div className="flex flex-col gap-2">
      {asking && (
        <DismissReason
          onDismiss={(reason) => {
            setDismissing(true)
            void dismissQuestion(teamId, sessionId, requestId, reason).finally(() =>
              setDismissing(false),
            )
          }}
          onClose={() => setAsking(false)}
        />
      )}
      <button
        type="button"
        disabled={dismissing}
        onClick={() => setAsking((open) => !open)}
        className="self-end text-[11px] text-tertiary hover:text-main"
      >
        {dismissing ? t('Dismissing...') : t('Dismiss question')}
      </button>
    </div>
  )
}
