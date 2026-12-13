import { t } from '../../i18n'
import { joinNames } from '../agent/joinNames'
import { presenceLook, presenceNote, presenceViewer } from '../agent/presenceReason'

import type { ChannelAgent } from '../../api/agent-types'
import type { RuntimeControl } from '../agent/panel/RuntimeSelector'
import type { OfflinePresence } from '../agent/presenceReason'

type OfflineMember = ChannelAgent & { presence: OfflinePresence }

/** A group chat's member Bots that cannot reply now, for any reason (#3308, #6838). */
export function offlineMembers(agents: ChannelAgent[]): OfflineMember[] {
  return agents.filter((agent): agent is OfflineMember => agent.presence?.state === 'offline')
}

/**
 * What a group chat's composer says about its member Bots that cannot reply: one is named with
 * why and what next, and its owner gets the fix in its details; several are named with their state.
 */
export function offlineNotice(
  agents: ChannelAgent[],
  viewerId: string,
  nameOf: (userId: string) => string | undefined,
  openBot?: (bot: string) => void,
): RuntimeControl['offlineAgent'] {
  const out = offlineMembers(agents)

  if (out.length === 0) return undefined
  const first = out[0]
  const kind = noticeKind(first.presence)

  if (out.length > 1) {
    const names = out.map((agent) =>
      t('{name} ({state})', { name: agent.title, state: presenceLook(agent.presence).label }),
    )

    return {
      kind,
      text: t('{names} can’t reply right now.', { names: joinNames(names) }),
      action: null,
    }
  }
  const viewer = presenceViewer(first, viewerId, nameOf)
  const text = t('{name}: {note}', {
    name: first.title,
    note: presenceNote(first.presence, viewer),
  })
  const label = viewer.owner ? ownerFix(first.presence) : undefined

  return {
    kind,
    text,
    action: label && openBot ? { label, run: () => openBot(first.sessionId) } : null,
  }
}

function noticeKind({ reason }: OfflinePresence) {
  if (reason === 'computer_offline') return 'offline'
  if (reason === 'sign_in_required') return 'signIn'

  return 'gone'
}

/** The owner's fix, which the Bot's details hold: its Runtime row signs in or switches. */
function ownerFix({ reason }: OfflinePresence): string | undefined {
  if (reason === 'owner_removed') return undefined
  if (reason === 'sign_in_required') return t('Sign in again')

  return t('Switch runtime')
}
