import { t } from '../../i18n'
import { usable } from '../../lib/agentName'
import { chatRowIndicator } from '../../lib/runtimeExecution'

import { failedReplyCause, failedReplyReason } from './failedReplyReason'

import type { RuntimeExecution } from '../../lib/runtimeExecution'
import type { RuntimeControl } from '../agent/panel/RuntimeSelector'

/** The runtime's error for the failed turn, empty when it gave none. */
function failureMessage(state: RuntimeExecution): string {
  const error = (state.lastOutcome as { error?: { message?: unknown } } | null | undefined)?.error

  // Without openab's `**Internal Error** (code: N)` display wrapper.
  return typeof error?.message === 'string'
    ? error.message.replace(/^\*\*[^*\n]+\*\* \(code: -?\d+\)\n/u, '')
    : ''
}

/**
 * Why a Bot's own chat got no reply (#7045): its last turn failed, which the sidebar's alert mark
 * says only in its tooltip. Only the cause is named, never the provider's text, except to the owner
 * of a custom agent: it is their own program, and only its words say what to fix. A lost or
 * outdated connection is the reachability banner's to say. The owner picks another runtime right
 * from the banner; with none to move to, it opens the runtime settings instead.
 */
export function failedReplyNotice(
  state: RuntimeExecution | undefined,
  owned: boolean,
  runtime?: RuntimeControl,
): RuntimeControl['offlineAgent'] {
  if (!state || state.state === 'disconnected' || state.state === 'unsupported') return undefined
  if (chatRowIndicator(state, false) !== 'error') return undefined
  const message = failureMessage(state)
  const cause = failedReplyCause(message)
  const ownWords =
    owned &&
    message !== '' &&
    runtime?.value?.provider === 'custom' &&
    (cause === 'other' || cause === 'auth')
  const said = t('Couldn’t reply: {reason}', {
    reason: ownWords ? message : failedReplyReason(cause),
  })
  const hint = t(
    'Each conversation gives a Custom ACP program its own HOME. To reuse its sign-in or settings, point it to its config folder in the runtime’s Environment.',
  )
  const notice = {
    kind: 'failed' as const,
    text: ownWords ? `${said}\n${hint}` : said,
    action: null,
  }

  // Too long a conversation is not the runtime's fault: another one would fail it too.
  if (!owned || !runtime?.onSelect || cause === 'context_too_long') return notice
  const elsewhere = runtime.options?.some(
    (instance) => instance.id !== runtime.value?.id && !instance.deletion && usable(instance),
  )

  if (elsewhere) return { ...notice, pickRuntime: true }
  const run = runtime.onSettings

  return run ? { ...notice, action: { label: t('Manage computers and runtimes'), run } } : notice
}
