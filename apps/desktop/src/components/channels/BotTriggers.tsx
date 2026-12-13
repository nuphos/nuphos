import { AlarmClock } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { TriggerRow } from '../agent/summary/TriggerRow'
import { useTriggers } from '../agent/summary/useTriggers'

import type { ReactNode } from 'react'

/** A group of controls: a label element would hand its clicks to the first one. */
function Group({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <span className="mb-1.5 block text-[12.5px] font-medium text-secondary">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[12px] text-tertiary">{hint}</span>}
    </div>
  )
}

/** The Bot's Triggers, each switch applied at once; Edit hands the change to the chat. */
export function BotTriggers({
  teamId,
  sessionId,
  name,
  onEdit,
}: {
  teamId: string
  sessionId: string
  name: string
  onEdit?: (message: string) => void
}) {
  const { triggers, loaded, error, pending, toggle } = useTriggers(teamId, sessionId)
  const [openId, setOpenId] = useState<string | null>(null)

  return (
    <Group
      label={t('Triggers')}
      hint={t('Switches apply right away. Ask {name} in chat to add or change a trigger.', {
        name,
      })}
    >
      {error && (
        <p role="alert" className="mb-1.5 text-xs text-status-danger">
          {t('Could not update triggers. Try again.')}
        </p>
      )}
      {!loaded && !error && <p className="text-xs text-tertiary">{t('Loading…')}</p>}
      {loaded && triggers.length === 0 && (
        <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-line-control px-4 py-6 text-center">
          <AlarmClock aria-hidden strokeWidth={1.75} className="mb-1 size-4 text-tertiary" />
          <p className="text-[13px] font-medium text-main">{t('No triggers yet')}</p>
          <p className="text-xs text-tertiary">
            {t('Ask {name} in chat to schedule recurring work.', { name })}
          </p>
        </div>
      )}
      {triggers.length > 0 && (
        <div className="divide-y divide-line-control rounded-lg border border-line-control">
          {triggers.map((trigger) => (
            <div key={trigger.id} className="px-3 py-1">
              <TriggerRow
                trigger={trigger}
                open={openId === trigger.id}
                busy={pending.has(trigger.id)}
                onToggleOpen={() => setOpenId((open) => (open === trigger.id ? null : trigger.id))}
                onToggle={(enabled) => void toggle(trigger, enabled)}
                onEdit={onEdit}
              />
            </div>
          ))}
        </div>
      )}
    </Group>
  )
}
