import { t } from '../../i18n'
import { memberDisplayName } from '../../lib/bindingAccess'
import { formatResetsDuration } from '../../lib/runtimeQuota'

import type { BotPresence, ChannelAgent } from '../../api/agent-types'
import type { TeamMember } from '../../types'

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

/** Why a Bot cannot reply, in plain words (#6838). */
export function presenceReason(presence: OfflinePresence): string {
  switch (presence.reason) {
    case 'computer_offline':
      return t('The computer this Bot runs on is asleep or disconnected.')
    case 'sign_in_required':
      return t('This Bot is signed out on its computer.')
    case 'usage_limit':
      return t('This Bot ran out of usage.')
    case 'runtime_deleted':
      return t('This Bot’s runtime was deleted.')
    case 'runtime_disabled':
      return t('This Bot’s runtime was turned off.')
    case 'owner_removed':
      return t('This Bot’s owner left the team.')
  }
}

/** Who is looking: the Bot's owner fixes it; anyone else is told whom to ask. */
export type PresenceViewer = { owner: boolean; ownerName?: string }

/** What to do next about a Bot that cannot reply, or who can do it (#6838). */
export function presenceNextStep(presence: OfflinePresence, viewer: PresenceViewer): string {
  const { reason } = presence

  if (reason === 'owner_removed') return t('It needs a new owner before it can reply.')
  if (reason === 'usage_limit') {
    const time = formatResetsDuration(presence.resetsAt)

    return time
      ? t('It can reply again in {time}.', { time })
      : t('It can reply again once its usage resets.')
  }
  if (viewer.owner) return ownerStep(reason)
  if (!viewer.ownerName) return t('Ask the Bot’s owner to fix this.')
  const owner = viewer.ownerName

  if (reason === 'computer_offline') return t('Ask {owner} to reconnect this Bot.', { owner })
  if (reason === 'sign_in_required') return t('Ask {owner} to sign this Bot in again.', { owner })

  return t('Ask {owner} to switch this Bot to another runtime.', { owner })
}

function ownerStep(
  reason: 'computer_offline' | 'sign_in_required' | 'runtime_deleted' | 'runtime_disabled',
) {
  if (reason === 'computer_offline')
    return t(
      'Wake or reconnect the computer, or reopen Nuphos after an update. You can also switch this Bot to a Box or another runtime.',
    )
  if (reason === 'sign_in_required')
    return t('Sign in again on its computer, or switch this Bot to another runtime.')

  return t('Switch this Bot to another runtime.')
}

/** The reason and the next step, as one note. */
export function presenceNote(presence: OfflinePresence, viewer: PresenceViewer): string {
  return t('{reason} {step}', {
    reason: presenceReason(presence),
    step: presenceNextStep(presence, viewer),
  })
}

/** How a chat member Bot looks to this viewer: its owner fixes it, anyone else asks the owner. */
export function presenceViewer(
  agent: Pick<ChannelAgent, 'ownerId'>,
  viewerId: string,
  nameOf: (userId: string) => string | undefined,
): PresenceViewer {
  if (agent.ownerId === viewerId) return { owner: true }
  const ownerName = nameOf(agent.ownerId)

  return { owner: false, ...(ownerName ? { ownerName } : {}) }
}

/** A teammate's name from the team's members, else from the people in the chat. */
export function nameFrom(
  members: TeamMember[] | null | undefined,
  people: { id: string; name: string }[] = [],
) {
  return (userId: string): string | undefined => {
    const member = members?.find((entry) => entry.id === userId)

    return member ? memberDisplayName(member) : people.find((p) => p.id === userId)?.name
  }
}

/** The note under a chat member Bot that cannot reply, for the Share card's list. */
export function memberPresenceNote(
  agents: ChannelAgent[],
  viewerId: string,
  members: TeamMember[] | null | undefined,
  people: { id: string; name: string }[],
) {
  const nameOf = nameFrom(members, people)

  return ({ id }: { id: string }): string | undefined => {
    const agent = agents.find((entry) => entry.sessionId === id)

    if (agent?.presence?.state !== 'offline') return undefined

    return presenceNote(agent.presence, presenceViewer(agent, viewerId, nameOf))
  }
}
