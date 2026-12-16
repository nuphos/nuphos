import clsx from 'clsx'
import { Keyboard, Loader2, Mic, MousePointer2, Square, TriangleAlert } from 'lucide-react'

import { Waveform } from '../../components/agent/panel/DictationBar'
import { formatElapsed } from '../../components/agent/panel/voiceDictation'
import { Button } from '../../components/ui/button'
import { INLINE_LINK } from '../../components/ui/inline-link'
import { t } from '../../i18n'

import { CloseButton, Hint, Hints, QuestionField, ReturnMark, ROUND } from './pointParts'
import { shortcutCombo } from './pointPlacement'
import { POINT_MAX_MS } from './usePointRecorder'

// The cards of a spoken question: listening, transcribing, and typing it when voice can't.

export function RecordingCard({
  shortcut,
  target,
  levels,
  elapsedMs,
  onCancel,
  onStop,
}: {
  /** The shortcut that started it, which also stops it. */
  shortcut: string
  target: string | null
  levels: number[]
  elapsedMs: number
  onCancel: () => void
  onStop: () => void
}) {
  // The last ten seconds count against the cap.
  const ending = POINT_MAX_MS - elapsedMs <= 10_000

  return (
    <div className="flex w-[320px] flex-col gap-3">
      <div className="flex items-center justify-between text-[13px] font-medium">
        <span className="inline-flex items-center gap-2 text-status-danger">
          <span className="size-2 rounded-full bg-status-danger" />
          {t('Listening')}
        </span>
        <span
          className={clsx('tabular-nums', ending ? 'text-status-danger' : 'text-tertiary')}
          aria-hidden
        >
          {formatElapsed(elapsedMs)}
          {ending && ` / ${formatElapsed(POINT_MAX_MS)}`}
        </span>
      </div>
      {target && (
        <div className="flex min-w-0 items-center gap-1.5 rounded-lg bg-surface-sunken px-2.5 py-1.5 text-[12px] text-secondary">
          <MousePointer2 className="size-3.5 shrink-0" />
          <span className="truncate">{t('Asking about {target}', { target })}</span>
        </div>
      )}
      <div className="flex items-center gap-3">
        <CloseButton onClick={onCancel} />
        <Waveform levels={levels} />
        <button
          type="button"
          className={`${ROUND} bg-action-primary text-inverse enabled:hover:opacity-90`}
          aria-label={t('Stop recording')}
          onClick={onStop}
        >
          <Square className="size-3 fill-current" />
        </button>
      </div>
      <Hints>
        <Hint combo={shortcutCombo(shortcut)}>{t('or Return to stop')}</Hint>
        <Hint combo="esc">{t('cancel')}</Hint>
      </Hints>
    </div>
  )
}

export function TranscribingCard({ onCancel }: { onCancel: () => void }) {
  return (
    <div className="flex w-[320px] items-center gap-3">
      <Loader2 className="size-5 shrink-0 animate-spin text-tertiary" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{t('Transcribing…')}</div>
        <div className="text-[12px] text-tertiary">
          {t('Your question is being turned into text.')}
        </div>
      </div>
      <CloseButton onClick={onCancel} />
    </div>
  )
}

/** Transcription failed: retry the same recording once, then only typing is left. */
export function TranscribeFailedCard({
  again,
  onRetry,
  onType,
  onCancel,
}: {
  again: boolean
  onRetry: () => void
  onType: () => void
  onCancel: () => void
}) {
  return (
    <div className="flex w-[360px] flex-col gap-3">
      <div className="flex gap-2.5">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium">{t('Transcription failed')}</div>
          <div className="mt-0.5 text-[12px] text-secondary">
            {again
              ? t("Still couldn't transcribe it. Type your question instead.")
              : t("Couldn't transcribe that. Try once more, or type it instead.")}
          </div>
        </div>
        <CloseButton onClick={onCancel} />
      </div>
      <div className="flex justify-end gap-2">
        {!again && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            {t('Retry')}
          </Button>
        )}
        <Button size="sm" onClick={onType}>
          <Keyboard className="size-3.5" />
          {t('Type instead')}
        </Button>
      </div>
    </div>
  )
}

/** Why the question is typed rather than spoken, and the one thing to do about it. */
export type TypeReason = {
  text: string
  action: { label: string; run: () => void } | null
} | null

export function TypeCard({
  reason,
  question,
  onChange,
  onContinue,
}: {
  reason: TypeReason
  question: string
  onChange: (value: string) => void
  onContinue: () => void
}) {
  return (
    <div className="flex w-[340px] flex-col gap-3">
      <div className="text-[13px] font-medium">{t('Type your question')}</div>
      {reason && (
        <div className="flex items-start gap-1.5 text-[12px] text-secondary">
          <Mic className="mt-0.5 size-3.5 shrink-0 text-tertiary" />
          <span className="min-w-0 flex-1">{reason.text}</span>
          {reason.action && (
            <button
              type="button"
              className={clsx(INLINE_LINK, 'shrink-0')}
              onClick={reason.action.run}
            >
              {reason.action.label}
            </button>
          )}
        </div>
      )}
      <QuestionField value={question} onChange={onChange} onSubmit={onContinue} />
      <div className="flex items-center justify-between">
        <Hints>
          <Hint combo="esc">{t('cancel')}</Hint>
        </Hints>
        <Button size="sm" disabled={!question.trim()} onClick={onContinue}>
          {t('Continue')}
          <ReturnMark />
        </Button>
      </div>
    </div>
  )
}
