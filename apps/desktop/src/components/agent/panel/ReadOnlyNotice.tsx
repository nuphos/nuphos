import { faSlack } from '@fortawesome/free-brands-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import clsx from 'clsx'
import { CircleAlert, ExternalLink, Loader2, X } from 'lucide-react'
import { useCallback, useState } from 'react'

import { api } from '../../../api'
import { t } from '../../../i18n'
import { conversationReadOnlyLabel } from '../../../lib/conversationActivityBadges'
import { Button } from '../../ui/button'
import { toast } from '../../ui/toast'

import { noticeCopy } from './agentBannerCopy'
import { bannerCopy, bannerLook } from './agentBannerVariants'
import { agentProblem } from './agentRowFix'
import { BannerRuntimePicker } from './BannerRuntimePicker'
import { CreditMeter } from './CreditMeter'
import { dismissCredit } from './creditSnooze'
import { useDeletedFreeBox } from './deletedFreeBox'
import { dismissDisk } from './diskSnooze'
import { ConversationActivityBadges } from './historyRows'
import { deletedFreeBoxText, runtimeGone, selectedAgentReachability } from './runtimeControlSignOut'
import { useAskedName } from './signInAsks'
import { slackThreadFallbackUrl } from './slackThreadUrl'
import { useClearCachesFix } from './useClearCachesFix'
import { useComputerNotice } from './useComputerNotice'
import { useOutdatedFix } from './useOutdatedFix'
import { usePickerFixes } from './usePickerFixes'

import type { BannerCopy } from './agentBannerCopy'
import type { BannerKind, BlockedKind } from './agentBannerVariants'
import type { RuntimeControl } from './RuntimeSelector'
import type { ViewOnlyNotice } from './viewOnlyNotice'
import type { AgentConversation, AgentSlackThread } from '../../../api'

export function ReadOnlyConversationNotice({
  activitySource,
  slackThread,
  label,
  action,
  secondary,
}: {
  activitySource?: AgentConversation['activitySource']
  slackThread?: AgentSlackThread | null
  // Overrides the default read-only copy — e.g. the gated "connect an
  // integration" guidance, which would otherwise be hidden behind this notice.
  label?: string
  /** What the viewer can do instead, beside the reason. */
  action?: ViewOnlyNotice['action']
  secondary?: ViewOnlyNotice['secondary']
}) {
  return (
    <div className="flex min-h-9 min-w-0 items-center gap-2">
      <ConversationActivityBadges source={activitySource} />
      <span
        className={clsx(
          'min-w-0 flex-1 text-[13px] text-secondary',
          // Beside an action the reason wraps rather than hide its end.
          action ? 'leading-snug' : 'truncate',
        )}
      >
        {label ?? conversationReadOnlyLabel(activitySource, Boolean(slackThread))}
      </span>
      {secondary && (
        <Button type="button" variant="ghost" size="sm" onClick={secondary.onSelect}>
          {secondary.label}
        </Button>
      )}
      {action && (
        <Button type="button" size="sm" onClick={action.onSelect}>
          {action.label}
        </Button>
      )}
      {slackThread && <span className="sr-only">{t('Use the Open thread button to reply.')}</span>}
    </div>
  )
}

export function OpenSlackThreadButton({ thread }: { thread: AgentSlackThread }) {
  const [opening, setOpening] = useState(false)
  const threadUrl = thread.url ?? slackThreadFallbackUrl(thread)

  const openThread = useCallback(() => {
    if (opening) return
    setOpening(true)
    api
      .appOpenExternal(threadUrl)
      .catch((err: unknown) => {
        toast.apiError(t('Failed to open Slack thread'), err)
      })
      .finally(() => setOpening(false))
  }, [opening, threadUrl])

  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={openThread}
      disabled={opening}
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium disabled:cursor-wait disabled:opacity-60"
      title={t('Open the linked Slack thread')}
      aria-label={t('Open the linked Slack thread')}
    >
      {opening ? (
        <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
      ) : (
        <FontAwesomeIcon icon={faSlack} className="h-3 w-3" />
      )}
      <span>{t('Open thread')}</span>
      <ExternalLink className="h-3 w-3" strokeWidth={1.8} />
    </Button>
  )
}

/** What the agent's computer says while it still takes the message, from `useComputerNotice`. */
const NOTICE_KINDS = new Set<BannerKind>(['disk', 'outdated', 'paused', 'creditOut', 'creditLow'])
const isNotice = (kind: BannerKind): kind is Exclude<BannerKind, BlockedKind> =>
  NOTICE_KINDS.has(kind)

const unreachableOf = (control: RuntimeControl) => {
  const reachability = selectedAgentReachability(control)

  return reachability === 'signIn' || reachability === 'offline' ? reachability : null
}

/**
 * Said before the message goes, not after it fails. A slim tab on the composer's
 * top edge: positioned out of flow, so showing or hiding it never moves the input.
 * Agent reachability owns this edge; anything else about the turn sits below.
 */
export function AgentStatusBanner({
  control,
  model,
  hero = false,
  onSwitchAgent,
}: {
  control: RuntimeControl
  /** The model the agent answers with, once known: a Box's free one is warned about. */
  model?: string
  /** The new-chat card: wider corners to clear. */
  hero?: boolean
  /** Set for a new chat, a gone agent, or an offline computer the conversation may leave: the fix is picking another. */
  onSwitchAgent?: () => void
}) {
  const unreachable = unreachableOf(control)
  // An agent that can take the message, on a computer about to fail it: said, without blocking.
  const { notice, device, reload } = useComputerNotice({ ...control, model })
  // Spent credits are the likelier cause of a failed reply, and come with their fix.
  const offlineKind =
    control.offlineAgent?.kind === 'failed' && notice?.kind === 'creditOut'
      ? null
      : control.offlineAgent?.kind
  // Its agent is gone: nothing else about it matters until the conversation moves.
  const blocked: BlockedKind | null =
    (runtimeGone(control) ? 'gone' : null) ?? unreachable ?? offlineKind ?? null
  const [noticed, setNoticed] = useState(notice)
  const active: BannerKind | null = blocked ?? notice?.kind ?? null
  // The words stay while the banner leaves, so it closes on what it said: about the agent it was
  // open for, not the one the conversation just moved to.
  const [said, setSaid] = useState({ kind: active, control })
  const { kind: shown, control: spoken } = said
  const boxDeleted = useDeletedFreeBox(spoken.teamId, spoken.value?.id, shown === 'gone')
  const deleted = shown === 'gone' && boxDeleted
  const selected = spoken.options?.find((instance) => instance.id === spoken.value?.id)
  // The same fix the picker offers for this agent, so the two never disagree.
  const { fixes, dialogs } = usePickerFixes({
    teamId: control.teamId,
    isTeamAdmin: Boolean(control.canUpdateTeamAgents),
    open: unreachable !== null,
    onSettings: control.onSettings,
    sessionId: control.sessionId,
  })
  const askedName = useAskedName(control.sessionId, selected?.id)
  const outdatedFix = useOutdatedFix(control.teamId ?? '', device, selected?.id, reload)
  const clearFix = useClearCachesFix(control.teamId ?? '', device)
  const fix =
    unreachableOf(spoken) && selected
      ? agentProblem(selected, undefined, fixes.viewer)?.fix
      : undefined

  if (active && (active !== shown || control !== spoken)) setSaid({ kind: active, control })
  if (notice && JSON.stringify(notice) !== JSON.stringify(noticed)) setNoticed(notice)
  // A Box the cleanup deleted is not a fault, so it is not shown as an error.
  const variant = shown ? bannerLook(deleted ? 'paused' : shown, noticed) : null
  let copy: BannerCopy = { text: '', action: null }

  if (shown && isNotice(shown))
    copy = noticeCopy(noticed, {
      ...outdatedFix,
      clear: clearFix.clear,
      // The agent's own sign-in, where a provider of the person's own is added.
      connect: selected ? () => fixes.run({ kind: 'signIn', instance: selected }) : undefined,
      switchAgent: onSwitchAgent,
    })
  else if (shown)
    copy = bannerCopy(
      shown,
      spoken,
      fix,
      { ...fixes, ...(askedName && { askedName }) },
      onSwitchAgent,
    )
  if (deleted) copy = { ...copy, text: deletedFreeBoxText() }
  // Read before the guards: runtimeGone narrows what it is handed.
  const offline = spoken.offlineAgent
  const picker = spoken

  const saysFailure =
    offline && !unreachableOf(spoken) && !runtimeGone(spoken) && !(shown && isNotice(shown))

  if (saysFailure) copy = { text: offline.text, action: offline.action }
  const { text, action } = copy
  const Icon = shown === 'signIn' && selected?.local?.probeError ? CircleAlert : variant?.Icon
  // Only the disk and low-credit warnings are the person's to put away: the rest fail the message.
  const putAway =
    shown === 'disk' && noticed?.kind === 'disk'
      ? () => dismissDisk(noticed.deviceId, noticed.percent)
      : shown === 'creditLow' && noticed?.kind === 'creditLow'
        ? () => dismissCredit(noticed.deviceId, noticed.usedPercent)
        : null
  const credit =
    (shown === 'creditOut' || shown === 'creditLow') &&
    (noticed?.kind === 'creditOut' || noticed?.kind === 'creditLow')
      ? noticed
      : null

  return (
    <>
      <div
        data-composer-overlay=""
        role="status"
        aria-hidden={!active}
        // Leaving, it keeps its words for the exit animation but takes no focus or clicks.
        inert={!active}
        className={clsx(
          't-toast composer-banner',
          active ? 'relative' : 'absolute bottom-0',
          active ? (hero ? 'mx-6' : 'mx-4') : hero ? 'inset-x-6' : 'inset-x-4',
          active ? 'is-open' : 'pointer-events-none',
        )}
      >
        {variant && Icon && (
          <div
            className={clsx(
              'relative overflow-hidden rounded-[inherit] border border-b-0 bg-composer',
              variant.border,
            )}
          >
            <span aria-hidden className={clsx('absolute inset-0', variant.tint)} />
            {/* A long reason wraps and the tab grows upward, never under the input. */}
            <div className="relative flex min-h-8 min-w-0 items-center gap-2 px-3 py-1 text-[12.5px] leading-snug text-secondary">
              <Icon aria-hidden className={clsx('h-3.5 w-3.5 shrink-0', variant.icon)} />
              <span className="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-line break-words">
                {text}
              </span>
              {credit && <CreditMeter credit={credit} />}
              {action && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="shrink-0"
                  onClick={action.run}
                >
                  {action.label}
                </Button>
              )}
              {saysFailure && offline.pickRuntime && <BannerRuntimePicker control={picker} />}
              {putAway && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="shrink-0"
                  title={t('Dismiss for today')}
                  aria-label={t('Dismiss for today')}
                  data-testid={`${String(shown)}-notice-dismiss`}
                  onClick={putAway}
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      {dialogs}
      {outdatedFix.dialog}
      {clearFix.dialog}
    </>
  )
}
