import clsx from 'clsx'
import {
  ArrowUp,
  CheckCircle2,
  ExternalLink,
  MessageSquare,
  Monitor,
  Plus,
  TriangleAlert,
} from 'lucide-react'

import { AgentAvatar } from '../../components/agent/AgentAvatar'
import { Button } from '../../components/ui/button'
import { AppSelect } from '../../components/ui/select'
import { t } from '../../i18n'

import { Hint, Hints, QuestionField, ROUND, SURFACE } from './pointParts'

import type { AskableBot } from '../../dashboards/askBot'
import type { SentInto } from './pointTarget'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

// The cards around the question: reading it back before it goes, what stopped it, and where it
// went.

/** The question's chip: where it goes, with a picture of it. */
function targetLabel(icon: ReactNode, name: string) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {icon}
      <span className="truncate">{name}</span>
    </span>
  )
}

/**
 * One floating row under the spot: what was pictured, the question, where it goes and Send,
 * with its keys beneath.
 */
export function ConfirmCard({
  team,
  thumbnail,
  question,
  onChange,
  task,
  bots,
  target,
  onTarget,
  onSend,
}: {
  team: string
  thumbnail: string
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
}) {
  const icon = 'size-4 shrink-0 text-tertiary'
  const targets = [
    { value: 'new', label: targetLabel(<Plus className={icon} />, t('New task')) },
    ...(task === null
      ? []
      : [
          {
            value: 'current',
            label: targetLabel(
              <MessageSquare className={icon} />,
              task ? t('Current task · {title}', { title: task }) : t('Current task'),
            ),
          },
        ]),
    ...(bots ?? []).map((bot) => ({
      value: bot.id,
      label: targetLabel(
        <AgentAvatar agentId={bot.id} avatar={bot.avatar} size={18} showBadge={false} />,
        bot.name,
      ),
    })),
  ]

  return (
    <div className="flex w-[520px] flex-col items-center gap-1.5">
      <div className={`flex w-full items-center gap-2 rounded-[28px] p-2 ${SURFACE}`}>
        <img
          src={thumbnail}
          alt=""
          className="h-10 w-12 shrink-0 rounded-l-[20px] rounded-r-lg border border-line-control object-cover"
        />
        <QuestionField
          value={question}
          onChange={onChange}
          onSubmit={onSend}
          className="max-h-24 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[14px] text-main outline-none [field-sizing:content] placeholder:text-quaternary"
        />
        {targets.length > 1 && (
          <AppSelect
            size="sm"
            className="max-w-[180px] shrink-0"
            triggerClassName="!rounded-full !border-transparent !bg-surface-sunken !pl-1.5 text-[13px] hover:!bg-state-hover"
            ariaLabel={t('Send to')}
            value={target}
            onValueChange={onTarget}
            options={targets}
            // A modal backdrop would cover the card and let the HUD pass its clicks through.
            modal={false}
          />
        )}
        <button
          type="button"
          className={`${ROUND} size-[38px] bg-action-primary text-inverse enabled:hover:opacity-90`}
          aria-label={t('Send')}
          disabled={!question.trim()}
          onClick={onSend}
        >
          <ArrowUp className="size-4" strokeWidth={2.4} />
        </button>
      </div>
      <div className={`rounded-full px-2.5 py-1 ${SURFACE}`}>
        <Hints>
          <Hint combo="enter">{t('send')}</Hint>
          <Hint combo="esc">{t('close')}</Hint>
          <span className="max-w-[160px] truncate">{team}</span>
        </Hints>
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
