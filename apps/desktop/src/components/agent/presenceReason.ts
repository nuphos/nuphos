import { t } from '../../i18n'
import { formatResetsDuration } from '../../lib/runtimeQuota'

import type { BotPresence, ChannelAgent } from '../../api/agent-types'

export type OfflinePresence = Extract<BotPresence, { state: 'offline' }>

/** The dot and word a member list shows for a Bot (#3308). The colours keep the runtime
 *  menu's meanings: green can reply, amber needs a person or a wait, red cannot run. */
export function presenceLook(presence: BotPresence): { color: string; label: string } {
  if (presence.state === 'online') return { color: 'bg-success', label: t('Online') }
  if (presence.state === 'busy') return { color: 'bg-success', label: t('Busy') }
  if (presence.reason === 'computer_offline') return { color: 'bg-error', label: t('Offline') }
  if (presence.reason === 'sign_in_required')
    return { color: 'bg-warning', label: t('Needs sign-in') }
  if (presence.reason === 'usage_limit') return { color: 'bg-warning', label: t('Out of usage') }

  return { color: 'bg-error', label: t('Unavailable') }
}

/** Why a Bot cannot reply, as the backend words it for this viewer (#7214), and when a Bot out
 *  of usage can reply again, worked out here so the time stays current. */
export function presenceMessage(presence: OfflinePresence, now: Date = new Date()): string {
  const message = presence.message || t('This Bot can’t reply right now.')
  const time = presence.reason === 'usage_limit' && formatResetsDuration(presence.resetsAt, now)

  if (!time) return message

  return t('{reason} {step}', {
    reason: message,
    step: t('It can reply again in {time}.', { time }),
  })
}

/** The note under a chat member Bot that cannot reply, for the Share card's list. */
export function memberPresenceNote(agents: ChannelAgent[]) {
  return ({ id }: { id: string }): string | undefined => {
    const agent = agents.find((entry) => entry.sessionId === id)

    return agent?.presence?.state === 'offline' ? presenceMessage(agent.presence) : undefined
  }
}
