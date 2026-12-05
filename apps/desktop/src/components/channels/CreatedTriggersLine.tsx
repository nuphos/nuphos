import { AlarmClock } from 'lucide-react'
import { Fragment } from 'react'

import { locale, t } from '../../i18n'
import { showBotTrigger } from '../../lib/botDetailsPanel'
import { fill } from '../agent/panel/timelineFill'
import { Rule } from '../agent/panel/timelineParts'

/**
 * "Release Notes created ⏰ weekly-draft · Off until you turn them on": the Triggers a Bot
 * was set up with, as a line between posts. A name opens Bot details at that Trigger.
 */
export function CreatedTriggersLine({
  bot,
  name,
  triggers,
}: {
  bot: string
  name: string
  triggers: { id: string; name: string }[]
}) {
  const names = triggers.map((trigger) => (
    <button
      key={trigger.id}
      type="button"
      onClick={() => showBotTrigger(bot, trigger.id)}
      className="inline-flex min-w-0 items-center gap-1 rounded font-medium text-secondary hover:text-main hover:underline"
    >
      <AlarmClock size={12} aria-hidden className="shrink-0" />
      <span className="truncate">{trigger.name}</span>
    </button>
  ))
  const listed = new Intl.ListFormat(locale, { type: 'conjunction' })
    .formatToParts(names.map((_, index) => String(index)))
    .map((part, index) => (
      <Fragment key={index}>
        {part.type === 'element' ? names[Number(part.value)] : part.value}
      </Fragment>
    ))

  return (
    <div className="flex justify-center py-1" data-created-triggers="">
      <Rule>
        {fill(t('{bot} created {triggers}'), {
          bot: <span className="font-medium text-secondary">{name}</span>,
          triggers: listed,
        })}
        <span aria-hidden>·</span>
        <span className="truncate">{t('Off until you turn them on')}</span>
      </Rule>
    </div>
  )
}
