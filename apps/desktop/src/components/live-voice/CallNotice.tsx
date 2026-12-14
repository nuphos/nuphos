import { useQuery } from '@tanstack/react-query'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { openInApp } from '../../app/workspace/openInApp'
import { useTeamRole } from '../../hooks/useTeamRole'
import { t } from '../../i18n'
import { startCall } from '../../lib/live-voice/callStore'
import { isMac } from '../../lib/platform'
import { resetDate, voiceBillingPath, voiceUsageQuery } from '../../lib/query/voice'
import { formatElapsed } from '../agent/panel/voiceDictation'
import { Button } from '../ui/button'

import { CallFrame, DismissButton } from './callParts'

import type { CallEnd, CallSnapshot } from '../../lib/live-voice/callStore'

/** Why the microphone would not open, and how to let it. */
function MicrophoneNotice({ end }: { end: CallEnd }) {
  const missing = (end.error as { name?: unknown } | undefined)?.name === 'NotFoundError'

  return (
    <CallFrame
      title={missing ? t('No microphone was found.') : t('Microphone access needed')}
      detail={
        isMac
          ? t('Allow it in System Settings › Microphone')
          : t('Allow microphone access in your system settings')
      }
    >
      {isMac && !missing && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void api.appAskMacPermission('microphone')}
        >
          {t('Open System Settings')}
        </Button>
      )}
      <DismissButton />
    </CallFrame>
  )
}

function MinutesNotice({ call, end }: { call: CallSnapshot; end: CallEnd }) {
  const { data: usage } = useQuery(voiceUsageQuery(call.teamId))
  const isAdmin = useTeamRole(call.teamId) === 'ADMINISTRATOR'
  const time = new Date(end.at).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })

  return (
    <CallFrame
      tone="error"
      title={t('Voice minutes used up')}
      titleTone="text-error"
      detail={
        usage
          ? t('Call ended at {time} · resets {date}', { time, date: resetDate(usage.resetsAt) })
          : t('Call ended at {time}', { time })
      }
    >
      {usage?.billingUrl &&
        (isAdmin ? (
          <Button size="sm" onClick={() => openInApp(voiceBillingPath(call.teamId))}>
            {t('Change plan')}
          </Button>
        ) : (
          <span className="shrink-0 text-[12px] text-secondary">
            {t('Only team administrators can change the plan.')}
          </span>
        ))}
      <DismissButton />
    </CallFrame>
  )
}

function FailedNotice({ call, end }: { call: CallSnapshot; end: CallEnd }) {
  const unsubscribed = parseAtlasError(end.error).code === 'subscription_required'

  return (
    <CallFrame
      tone="error"
      title={t("Voice isn't available right now")}
      titleTone="text-error"
      detail={
        unsubscribed ? t('Live voice needs a subscription.') : t('The call could not connect.')
      }
    >
      {!unsubscribed && (
        <Button size="sm" variant="secondary" onClick={() => void startCall(call)}>
          {t('Try again')}
        </Button>
      )}
      <DismissButton />
    </CallFrame>
  )
}

function endedDetail(call: CallSnapshot, end: CallEnd) {
  const duration = formatElapsed(call.liveAt === undefined ? 0 : end.at - call.liveAt)

  if (end.reason === 'limit')
    return t('{duration} · the call reached its longest length', { duration })
  if (end.chargedSeconds === undefined) return duration

  return t('{duration} · {minutes} min of voice used', {
    duration,
    minutes: Math.ceil(end.chargedSeconds / 60),
  })
}

/** How the window's call ended, until it is dismissed or called again. */
export function CallNotice({ call, end }: { call: CallSnapshot; end: CallEnd }) {
  if (end.reason === 'microphone') return <MicrophoneNotice end={end} />
  if (end.reason === 'minutes') return <MinutesNotice call={call} end={end} />
  if (end.reason === 'failed') return <FailedNotice call={call} end={end} />

  return (
    <CallFrame title={t('Call ended')} detail={endedDetail(call, end)}>
      <Button size="sm" variant="secondary" onClick={() => void startCall(call)}>
        {t('Call again')}
      </Button>
      <DismissButton />
    </CallFrame>
  )
}
