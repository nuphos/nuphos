import { ExternalLink, RotateCw } from 'lucide-react'

import { api } from '../../api'
import { t } from '../../i18n'

import { ConfirmCard, NoticeCard, SentCard } from './PointCards'
import { windowName } from './pointPlacement'
import { RecordingCard, TranscribeFailedCard, TranscribingCard, TypeCard } from './PointVoiceCards'

import type { PointAsk } from '../../api/app-types'
import type { Notice } from './PointCards'
import type { TypeReason } from './PointVoiceCards'
import type { PointQuestion, PointStage } from './usePointQuestion'

// Which card a step of the question shows, and what its buttons do.

function openNuphos(q: PointQuestion) {
  void window.api.pointHudOpenNuphos(null)
  q.close()
}

function askScreen(q: PointQuestion) {
  api
    .appAskMacPermission('screen')
    .then(() => api.appMacPermissions())
    .then((granted) => {
      if (!granted?.screen) q.setStage({ kind: 'restart' })
    })
    .catch(() => q.setStage({ kind: 'restart' }))
}

type NoticeStage = 'screen' | 'restart' | 'capture' | 'offline' | 'signed-out' | 'no-team'

/** The card for a step that stopped the question. */
function notice(q: PointQuestion, ask: PointAsk, kind: NoticeStage): Notice {
  switch (kind) {
    case 'screen':
      return {
        screen: true,
        title: t('Allow screen recording'),
        body: t(
          'Point and Ask needs to see the window you point at. Turn on Nuphos in System Settings › Screen Recording.',
        ),
        action: { label: t('Allow'), run: () => askScreen(q) },
      }
    case 'restart':
      return {
        screen: true,
        title: t('Quit and reopen to finish'),
        body: t(
          'macOS applies Screen Recording only after Nuphos restarts. Nothing is captured until then.',
        ),
        action: { label: t('Quit and reopen Nuphos'), run: () => void api.appRelaunch() },
      }
    case 'capture':
      return {
        title: t("Couldn't capture the screen"),
        body: t('Nothing was sent. Try again.'),
        action: {
          label: t('Try again'),
          icon: RotateCw,
          run: () => void window.api.pointHudRetry(),
        },
      }
    case 'offline':
      return {
        title: t("Couldn't reach Nuphos"),
        body: t('Your screenshot is kept. Check your connection and retry.'),
        action: { label: t('Retry'), icon: RotateCw, run: () => void q.start(ask) },
      }
    case 'signed-out':
      return {
        title: t('Sign in to Nuphos to ask'),
        body: t("Point and Ask sends to your team, and you're signed out."),
        action: { label: t('Open Nuphos'), icon: ExternalLink, run: () => openNuphos(q) },
      }
    case 'no-team':
      return {
        title: t('Join a team to ask'),
        body: t('Point and Ask sends to a team, and this account has none yet.'),
        action: { label: t('Open Nuphos'), icon: ExternalLink, run: () => openNuphos(q) },
      }
  }
}

function typeReason(
  q: PointQuestion,
  reason: Extract<PointStage, { kind: 'typing' }>['reason'],
): TypeReason {
  const { team } = q

  switch (reason) {
    case 'subscription':
      // Only an administrator can subscribe; anyone else is told whom to ask.
      return team && (team.role === undefined || team.role === 'ADMINISTRATOR')
        ? {
            text: t('Voice input needs a subscription.'),
            action: {
              label: t('Subscribe'),
              run: () => void window.api.pointHudOpenNuphos(`/teams/${team.id}/settings/billing`),
            },
          }
        : {
            text: t('Voice input needs a subscription. Ask a team administrator to subscribe.'),
            action: null,
          }
    case 'microphone':
      return {
        text: t('Microphone is off for Nuphos.'),
        action: {
          label: t('Open System Settings'),
          run: () => void window.api.pointHudOpenMicrophoneSettings(),
        },
      }
    case 'unavailable':
      return { text: t("Voice input isn't available right now."), action: null }
    case null:
      return null
  }
}

export function PointStageCard({ q, ask }: { q: PointQuestion; ask: PointAsk }) {
  const { stage } = q

  switch (stage.kind) {
    case 'starting':
      return null
    case 'screen':
    case 'restart':
    case 'capture':
    case 'offline':
    case 'signed-out':
    case 'no-team':
      return <NoticeCard notice={notice(q, ask, stage.kind)} onCancel={q.close} />
    case 'recording':
      return (
        <RecordingCard
          shortcut={ask.shortcut}
          target={ask.window && windowName(ask.window)}
          levels={q.recorder.levels}
          elapsedMs={q.recorder.elapsedMs}
          onCancel={q.close}
          onStop={() => q.recorder.stop(true)}
        />
      )
    case 'transcribing':
      return <TranscribingCard onCancel={q.close} />
    case 'transcribe-failed':
      return (
        <TranscribeFailedCard
          again={stage.again}
          onRetry={() => {
            if (q.team) void q.transcribe(q.team.id, ask.id, stage.audio, true)
          }}
          onType={() => q.setStage({ kind: 'typing', reason: null })}
          onCancel={q.close}
        />
      )
    case 'typing':
      return (
        <TypeCard
          reason={typeReason(q, stage.reason)}
          question={q.question}
          onChange={q.setQuestion}
          onContinue={() => {
            if (q.question.trim()) q.setStage({ kind: 'confirm' })
          }}
        />
      )
    case 'confirm':
      return (
        ask.picture && (
          <ConfirmCard
            team={q.team?.name ?? ''}
            thumbnail={ask.picture.thumbnail}
            pointed={[
              ask.window && windowName(ask.window),
              `${String(ask.picture.width)} × ${String(ask.picture.height)}`,
            ]
              .filter(Boolean)
              .join(' · ')}
            question={q.question}
            onChange={q.setQuestion}
            task={q.task}
            bots={q.bots}
            target={q.target}
            onTarget={q.setTarget}
            onSend={() => void q.send()}
            onCancel={q.close}
          />
        )
      )
    case 'sent':
      return <SentCard into={stage.into} onOpen={() => openNuphos(q)} onDone={q.close} />
  }
}
