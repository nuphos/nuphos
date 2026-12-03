import { clsx } from 'clsx'
import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { t } from '../../i18n'
import { formatElapsed } from '../agent/panel/voiceDictation'
import { Tooltip } from '../ui/tooltip'

import { showBotQuestion } from './showBotQuestion'
import { useBotWork, useTicking } from './useBotWork'

import type { BotWork, Step } from './botWork'
import type { RefObject } from 'react'

function stepText(step: Step): string {
  if (step.kind === 'words') return step.text
  if (step.kind === 'command') return t('Running: {command}', { command: step.command })
  // A step's title already says what it does ("Context compacting"), as the chat shows it.
  if (step.kind === 'tool') return step.title

  return t('Thinking…')
}

function askingText(work: BotWork & { kind: 'asking' }): string {
  if (!work.question) return t('Needs your input')
  if (work.count > 1)
    return t('Needs your input ({count}): {q}', { count: work.count, q: work.question })

  return t('Needs your input: {q}', { q: work.question })
}

function waitingText(work: BotWork & { kind: 'waiting' }): string {
  const names = work.kids.map((kid) => kid.conversation.title).join(', ')

  return work.kids.length === 1
    ? t('Waiting on 1 Task: {names}', { names })
    : t('Waiting on {count} Tasks: {names}', { count: work.kids.length, names })
}

/** The line the pill says outright, kept to what someone here can act on. */
function saidText(work: Exclude<BotWork, { kind: 'turn' }>): string {
  if (work.kind === 'onboarding') return t('Getting started')
  if (work.kind === 'asking') return askingText(work)
  if (work.kind === 'waiting') return waitingText(work)

  return t('Working in the background')
}

/**
 * What the pill says outright, and what hovering it tells. A turn's own step is
 * the Bot's business: the spinner stands for it, and only a hover says what it is.
 */
function pillWords(work: BotWork): { text: string; hover: string } {
  if (work.kind === 'turn') return { text: '', hover: stepText(work.step) }
  const said = saidText(work)

  return { text: said, hover: said }
}

function pillClass(asking: boolean, pressable: boolean): string {
  return clsx(
    'titlebar-no-drag hidden h-[26px] max-w-[min(420px,100%)] items-center gap-1.5 rounded-full px-2.5 text-[12.5px] leading-[18px] font-normal outline-none focus-visible:ring-2 focus-visible:ring-line-focus @[120px]:inline-flex',
    asking ? 'bg-warning/[0.08] text-warning' : 'bg-state-hover text-tertiary',
    pressable && (asking ? 'hover:bg-warning/[0.12]' : 'hover:bg-state-selected'),
  )
}

/**
 * Beside the Bot's name in its chat's title bar, while the Bot or a Task under
 * it works: what still waits for someone here and for how long, as its sidebar
 * row knows it. Nothing is drawn, and no room is kept, while the Bot rests.
 */
export function BotStatusPill({
  teamId,
  botId,
  channelId,
  chat,
  onOpenTask,
  onOpenLink,
}: {
  teamId: string
  /** The chat's Bot; a chat without one draws nothing. */
  botId: string | undefined
  channelId: string
  /** The chat's scroller, where an open question's card is found. */
  chat: RefObject<HTMLElement | null>
  /** Opens the Bot's Task page; absent for a viewer who may not open it. */
  onOpenTask?: (botId: string) => void
  onOpenLink?: (href: string) => boolean
}) {
  const { work, since } = useBotWork(teamId, botId, channelId)
  const now = useTicking(work !== null && since !== undefined)
  const words = useRef<HTMLSpanElement>(null)
  const [cut, setCut] = useState(false)

  // Only cut-off words get the tooltip, so it is measured as the work or the room change.
  useEffect(() => {
    const el = words.current

    if (!el) return
    const measure = () => setCut(el.scrollWidth > el.clientWidth)
    const observer = new ResizeObserver(measure)

    measure()
    observer.observe(el)

    return () => observer.disconnect()
  }, [work])

  if (!work || !botId) return null
  const { text, hover } = pillWords(work)
  const asking = work.kind === 'asking'
  const onClick = asking
    ? () => showBotQuestion(chat.current, teamId, work.id, onOpenLink)
    : undefined
  // A Bot getting started opens its Task too, so a stalled setup can be seen.
  const openWork = !asking && onOpenTask ? () => onOpenTask(botId) : onClick
  const Pill = openWork ? 'button' : 'div'

  return (
    // Its own container, so the pill leaves altogether once under 120px remain.
    <div className="@container flex min-w-0 flex-1 items-center pl-0.5">
      <Tooltip
        content={hover}
        side="bottom"
        align="start"
        delay={500}
        // A turn says nothing in the bar, so hovering it always has the step to
        // give; words of its own are worth a hover only once they are cut off.
        disabled={text !== '' && !cut}
        trigger={
          <Pill
            type={openWork ? 'button' : undefined}
            onClick={openWork}
            role={openWork ? undefined : 'status'}
            // Its words name it, so a pill that only spins is not left unnamed.
            aria-label={hover}
            className={pillClass(asking, openWork !== undefined)}
          />
        }
      >
        {asking || work.kind === 'onboarding' ? (
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
        ) : (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
        )}
        {/* Empty for a turn, where only the hover says the step: no words, no room. */}
        <span
          ref={words}
          className={clsx('min-w-0 truncate empty:hidden', asking && 'font-medium')}
        >
          {text}
        </span>
        {/* No run says when it started: no time rather than a wrong one. */}
        {since !== undefined && (
          <span className="shrink-0 tabular-nums opacity-70">{formatElapsed(now - since)}</span>
        )}
      </Tooltip>
    </div>
  )
}
