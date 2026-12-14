import { t } from '../../i18n'
import { chatRowIndicator, runtimeStateLabel } from '../../lib/runtimeExecution'
import { joinNames } from '../agent/joinNames'
import { presenceLook, presenceNote, presenceViewer } from '../agent/presenceReason'

import type { ChannelAgent } from '../../api/agent-types'
import type { RuntimeExecution } from '../../lib/runtimeExecution'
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

/** What the runtime said when the turn failed, or its state's label when it said nothing. */
/** The provider's error, one line without markdown: the notice's tooltip. */
function failureDetail(state: RuntimeExecution): string {
  const error = (state.lastOutcome as { error?: { message?: unknown } } | null | undefined)?.error

  return typeof error?.message === 'string'
    ? error.message
        .replace(/\*\*|`/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    : ''
}

const SHORT_REASON = 80

/**
 * What went wrong, in a few words: a provider's error is often a paragraph of codes, URLs and
 * request ids. A short one is already plain; a long one names its cause or is cut.
 */
function failureReason(state: RuntimeExecution, detail: string): string {
  if (!detail) return runtimeStateLabel(state)
  if (detail.length <= SHORT_REASON) return detail
  if (/\b401\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|incorrect api key|authenticat/iu.test(detail))
    return t('The API key or sign-in was rejected')
  if (/\b429\b|rate.?limit|usage limit|quota/iu.test(detail)) return t('Usage limit reached')
  if (/econnrefused|etimedout|enotfound|network|timed out/iu.test(detail))
    return t('Couldn’t reach the model provider')
  if (/model\b.*\b(not found|does not exist|not supported)/iu.test(detail))
    return t('The model isn’t available')

  return `${detail.slice(0, SHORT_REASON).trimEnd()}…`
}

/**
 * Why a Bot's own chat got no reply (#7045): its last turn failed, which the sidebar's alert mark
 * says only in its tooltip. A lost or outdated connection is the reachability banner's to say.
 * The owner moves the Bot to another runtime in its details.
 */
export function failedReplyNotice(
  state: RuntimeExecution | undefined,
  owned: boolean,
  openDetails?: () => void,
): RuntimeControl['offlineAgent'] {
  if (!state || state.state === 'disconnected' || state.state === 'unsupported') return undefined
  if (chatRowIndicator(state, false) !== 'error') return undefined
  const detail = failureDetail(state)

  return {
    kind: 'failed',
    text: t('Couldn’t reply: {reason}', { reason: failureReason(state, detail) }),
    ...(detail && { detail }),
    action: owned && openDetails ? { label: t('Switch runtime'), run: openDetails } : null,
  }
}
