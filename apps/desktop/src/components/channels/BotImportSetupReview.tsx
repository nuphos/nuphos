import clsx from 'clsx'
import { MessagesSquare, TriangleAlert } from 'lucide-react'
import { useId } from 'react'

import { t } from '../../i18n'
import { isBotRow } from '../../lib/agentAvatarChoices'
import { botAvatarUrl } from '../../lib/botAvatars'
import { composioEventSummary, isKnownComposioEvent } from '../../views/triggers/composioEvent'
import { Checkbox } from '../ui/checkbox'

import type { AgentConversation } from '../../api'
import type { BotImportPreview, BotImportSetup } from '../../api/bot-import-types'

/** When a routine runs: its cron, the event it waits for, or why it needs manual setup. */
function scheduleText({ schedule, timeZone }: BotImportSetup['schedules'][number]) {
  if (schedule.kind === 'cron') return `${schedule.expression} · ${timeZone}`
  // An event fires when it happens, whatever the time zone.
  if (schedule.kind === 'event') return composioEventSummary(schedule)

  return `${String(schedule.seconds)}s — ${t('Requires manual setup')} · ${timeZone}`
}

/** A Bot's picture from the bundle, else the one its conversation will have; an icon for a chat. */
export function SetupAvatar({
  preview,
  item,
}: {
  preview: BotImportPreview
  item: BotImportPreview['items'][number]
}) {
  if (item.kind === 'chat')
    return (
      <span className="flex size-8 shrink-0 items-center justify-center text-secondary">
        <MessagesSquare className="size-4" aria-hidden="true" />
      </span>
    )

  return (
    <img
      src={preview.avatars?.[item.key] ?? botAvatarUrl(item.sessionId)}
      alt=""
      // Only an uploaded picture is cropped; a built-in character would lose its hat.
      className={clsx('size-8 shrink-0', preview.avatars?.[item.key] && 'rounded-full')}
    />
  )
}

export function SetupReview({
  preview,
  setup,
  kind,
  summary,
  selected,
  onSelect,
  existing,
}: {
  preview: BotImportPreview
  setup: BotImportSetup
  kind: 'bot' | 'chat'
  summary: (string | false | 0)[]
  selected: boolean
  onSelect: (value: boolean) => void
  /** The viewer's conversations, to warn a Bot whose schedules an existing one may repeat. */
  existing?: AgentConversation[]
}) {
  const item = preview.items.find((entry) => entry.kind === kind && entry.key === setup.key)
  const id = useId()
  const count = setup.schedules.length
  const parts = [
    ...summary,
    count === 1 ? t('1 schedule') : count && t('{count} schedules', { count }),
  ].filter(Boolean)
  // Only a cron or a known event becomes a Trigger; the rest is left for manual setup.
  const runsTwice =
    setup.schedules.some(
      ({ schedule }) =>
        schedule.kind === 'cron' ||
        (schedule.kind === 'event' && isKnownComposioEvent(schedule.event)),
    ) &&
    existing?.some(
      (row) =>
        // The Bot this batch itself creates is not a second one.
        row.sessionId !== item?.sessionId &&
        !row.archivedAt &&
        isBotRow(row) &&
        row.title.trim() === setup.name.trim(),
    )

  return (
    <section className="flex items-start gap-3 py-3">
      <Checkbox
        id={id}
        className="mt-2"
        checked={selected}
        onCheckedChange={onSelect}
        aria-label={setup.name}
      />
      {item && <SetupAvatar preview={preview} item={item} />}
      <div className="min-w-0 flex-1 break-words">
        <label htmlFor={id} className="block cursor-pointer">
          <span className="block font-medium">{setup.name}</span>
          <span className="block text-xs text-tertiary">
            {parts.join(' · ') || t('Instructions only')}
          </span>
        </label>
        {runsTwice && (
          <p className="flex gap-1.5 text-xs text-status-warning">
            <TriangleAlert className="mt-px size-[13px] shrink-0" aria-hidden="true" />
            {t(
              'A Bot with this name already exists. Importing creates a second one with its own copy of these schedules. If both are on, each task runs twice.',
            )}
          </p>
        )}
        {setup.manualTasks.map((task, index) => (
          <p key={index} className="text-xs text-status-warning">
            {t('Manual setup')}: {task.name} — {task.reason}
          </p>
        ))}
        {setup.schedules.map((routine) => (
          <p
            key={routine.key}
            className={clsx(
              'text-xs',
              routine.schedule.kind === 'interval' ? 'text-status-warning' : 'text-secondary',
            )}
          >
            {routine.name} · {scheduleText(routine)} ·{' '}
            {preview.manifest.source.application === 'grok-bot' && routine.requestedEnabled
              ? t('Requested active')
              : t('Disabled')}
          </p>
        ))}
        <details className="text-xs text-secondary">
          <summary className="cursor-pointer">{t('Details')}</summary>
          <p className="whitespace-pre-wrap py-2">{setup.instructions}</p>
          {setup.memories.map((memory, index) => (
            <p key={index}>• {memory}</p>
          ))}
        </details>
      </div>
    </section>
  )
}
