import clsx from 'clsx'
import { CheckCircle2, ExternalLink, Monitor, MousePointer2, TriangleAlert } from 'lucide-react'

import { Button } from '../../components/ui/button'
import { AppSelect } from '../../components/ui/select'
import { t } from '../../i18n'

import { CloseButton, Hint, Hints, QuestionField, ReturnMark } from './pointParts'

import type { AskableBot } from '../../dashboards/askBot'
import type { SentInto } from './pointTarget'
import type { LucideIcon } from 'lucide-react'

// The cards around the question: reading it back before it goes, what stopped it, and where it
// went.

export function ConfirmCard({
  team,
  thumbnail,
  pointed,
  question,
  onChange,
  task,
  bots,
  target,
  onTarget,
  onSend,
  onCancel,
}: {
  team: string
  thumbnail: string
  pointed: string
  question: string
  onChange: (value: string) => void
  /** The task open in Nuphos, which the question can go into instead of a new one. */
  task: string | null
  /** The Bots it can go to instead; null until listed. */
  bots: AskableBot[] | null
  /** `new`, `current` or a Bot's id. */
  target: string
  onTarget: (target: string) => void
  onSend: () => void
  onCancel: () => void
}) {
  const targets = [
    { value: 'new', label: t('New task') },
    ...(task === null
      ? []
      : [
          {
            value: 'current',
            label: task ? t('Current task · {title}', { title: task }) : t('Current task'),
          },
        ]),
    ...(bots ?? []).map((bot) => ({ value: bot.id, label: bot.name })),
  ]

  return (
    <div className="flex w-[420px] flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 text-[13px] font-medium">{t('Ask about this')}</div>
        <span className="max-w-[140px] truncate text-[12px] text-tertiary">{team}</span>
        <CloseButton onClick={onCancel} />
      </div>
      <img
        src={thumbnail}
        alt=""
        className="max-h-[200px] w-full rounded-lg border border-line-control object-contain"
      />
      <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-secondary">
        <MousePointer2 className="size-3.5 shrink-0 text-tertiary" />
        <span className="truncate">{t('Pointed at: {target}', { target: pointed })}</span>
      </div>
      <QuestionField value={question} onChange={onChange} onSubmit={onSend} />
      {targets.length > 1 && (
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-[12px] text-secondary">{t('Send to')}</span>
          <AppSelect
            size="sm"
            className="min-w-0 flex-1"
            triggerClassName="w-full text-[12px]"
            ariaLabel={t('Send to')}
            value={target}
            onValueChange={onTarget}
            options={targets}
            // A modal backdrop would cover the card and let the HUD pass its clicks through.
            modal={false}
          />
        </div>
      )}
      <div className="flex items-center gap-2">
        <Hints>
          <Hint combo="esc">{t('cancel')}</Hint>
        </Hints>
        <div className="flex-1" />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('Cancel')}
        </Button>
        <Button size="sm" disabled={!question.trim()} onClick={onSend}>
          {t('Send')}
          <ReturnMark />
        </Button>
      </div>
    </div>
  )
}

export type Notice = {
  /** Screen Recording asks; anything else went wrong. */
  screen?: boolean
  title: string
  body: string
  action: { label: string; icon?: LucideIcon; run: () => void }
}

/** What stopped the question, with one way forward and Cancel. */
export function NoticeCard({ notice, onCancel }: { notice: Notice; onCancel: () => void }) {
  const Icon = notice.screen ? Monitor : TriangleAlert
  const ActionIcon = notice.action.icon

  return (
    <div className="flex w-[360px] flex-col gap-3">
      <div className="flex gap-2.5">
        <Icon
          className={clsx(
            'mt-0.5 size-4 shrink-0',
            notice.screen ? 'text-secondary' : 'text-status-warning',
          )}
        />
        <div className="min-w-0">
          <div className="text-[13px] font-medium">{notice.title}</div>
          <div className="mt-0.5 text-[12px] text-secondary">{notice.body}</div>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('Cancel')}
        </Button>
        <Button size="sm" onClick={notice.action.run}>
          {ActionIcon && <ActionIcon className="size-3.5" />}
          {notice.action.label}
        </Button>
      </div>
    </div>
  )
}

function sentTitle(into: SentInto | null) {
  if (into === null) return t('Sent to a new task')
  if (into.bot) return t('Sent to {name}', { name: into.title })

  return into.title
    ? t('Added to "{title}"', { title: into.title })
    : t('Added to the current task')
}

/**
 * Sent: says where the question went, then goes by itself, unless the pointer rests on the
 * card (its wrapper is the hover group).
 */
export function SentCard({
  into,
  onOpen,
  onDone,
}: {
  /** The task or Bot it went to (title '' when unknown); null for a new task. */
  into: SentInto | null
  onOpen: () => void
  onDone: () => void
}) {
  return (
    <div className="flex w-[400px] items-center gap-3">
      <CheckCircle2 className="size-5 shrink-0 text-status-success" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium">{sentTitle(into)}</div>
        <div className="text-[12px] text-tertiary">
          {t('Your question and screenshot are on their way.')}
        </div>
      </div>
      <Button size="sm" variant="secondary" onClick={onOpen}>
        <ExternalLink className="size-3.5" />
        {t('Open in Nuphos')}
      </Button>
      <div
        className="point-countdown absolute inset-x-0 bottom-0 h-0.5 origin-left bg-line-focus group-hover:[animation-play-state:paused]"
        onAnimationEnd={onDone}
      />
    </div>
  )
}
