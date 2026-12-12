import { useEffect, useState } from 'react'

import { t } from '../../../i18n'
import { takeBotTriggerAsk, useBotTriggerAsks } from '../../../lib/botDetailsPanel'

import { SummarySection } from './ChatSummaryRows'
import { TriggerRow } from './TriggerRow'
import { useTriggers } from './useTriggers'

export function ChatSummaryTriggers({ teamId, sessionId }: { teamId: string; sessionId: string }) {
  const { triggers, loaded, error, pending, update } = useTriggers(teamId, sessionId)
  const [openId, setOpenId] = useState<string | null>(null)
  const asks = useBotTriggerAsks()

  // A chat line naming a Trigger asked for it, before or after the rows loaded.
  useEffect(() => {
    const asked = takeBotTriggerAsk(triggers.map((trigger) => trigger.id))

    if (!asked) return
    // Not cancelled on cleanup: the ask is already taken, so a rerun would lose it.
    requestAnimationFrame(() => {
      setOpenId(asked)
      document.getElementById(`trigger-row-${asked}`)?.scrollIntoView({ block: 'nearest' })
    })
  }, [asks, triggers])

  return (
    <SummarySection title={t('Triggers')}>
      {error && (
        <p role="alert" className="text-xs text-status-danger">
          {t('Could not update triggers. Try again.')}
        </p>
      )}
      {!loaded && !error && <p className="text-xs text-tertiary">{t('Loading…')}</p>}
      {loaded && triggers.length === 0 && (
        <p className="text-xs text-tertiary">{t('Ask here to schedule recurring work.')}</p>
      )}
      {triggers.map((trigger) => (
        // The id lets a chat line scroll to this row; Edit Bot renders the same row without it.
        <div key={trigger.id} id={`trigger-row-${trigger.id}`}>
          <TriggerRow
            trigger={trigger}
            open={openId === trigger.id}
            busy={pending.has(trigger.id)}
            onToggleOpen={() => setOpenId((open) => (open === trigger.id ? null : trigger.id))}
            onToggle={(enabled) => void update(trigger, { enabled })}
            onQuietChange={(quietWhenNoPost) => void update(trigger, { quietWhenNoPost })}
            askHint={t('Ask here to change this trigger.')}
          />
        </div>
      ))}
    </SummarySection>
  )
}
