import { useLayoutEffect, useRef, useState } from 'react'

import { t } from '../../i18n'
import { BotPersonaField } from '../agent/BotPersonaField'
import { sectionClass } from '../agent/summary/ChatSummaryRows'
import { useBotPersona } from '../agent/useBotPersona'
import { toast } from '../ui/toast'

import { saveBotInstructionText, useSaveQueue } from './botSettingsSave'
import { BotTriggers } from './BotTriggers'

import type { ReactNode } from 'react'

/** A titled block, the same border and no fill as the other details sections. */
function SettingsGroup({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ReactNode
}) {
  return (
    <section aria-label={title} className={sectionClass}>
      <h3 className="text-[13px] font-medium text-main">{title}</h3>
      <div className="flex flex-col gap-1.5 pt-2">
        {children}
        {hint && <p className="text-[12px] leading-4 text-tertiary">{hint}</p>}
      </div>
    </section>
  )
}

/** Instructions and Triggers, below Runtime and Needs your input so the face stays a header. */
export function BotSettingsMore({
  teamId,
  bot,
  title,
  instructions,
  onEdited,
  onEditTrigger,
}: {
  teamId: string
  bot: string
  title: string
  instructions: string
  onEdited: () => void
  onEditTrigger?: (message: string) => void
}) {
  const [draft, setDraft] = useState(instructions)
  const [seen, setSeen] = useState(instructions)
  const [dirty, setDirty] = useState(false)
  const [forBot, setForBot] = useState(bot)
  const enqueue = useSaveQueue()
  // The latest text for this Bot, read when the Bot changes or the panel goes away.
  const committed = useRef({ teamId, bot, draft, dirty, seen })
  const enqueueRef = useRef(enqueue)
  const onEditedRef = useRef(onEdited)

  if (forBot !== bot) {
    setForBot(bot)
    setDraft(instructions)
    setSeen(instructions)
    setDirty(false)
  } else if (seen !== instructions && !dirty) {
    setSeen(instructions)
    setDraft(instructions)
  }

  useLayoutEffect(() => {
    return () => {
      const snap = committed.current

      if (!snap.dirty || snap.draft === snap.seen) return
      void enqueueRef.current(async () => {
        try {
          await saveBotInstructionText(snap.teamId, snap.bot, snap.draft)
          onEditedRef.current()
        } catch (error) {
          toast.apiError(t('Could not save Bot'), error)
        }
      })
    }
  }, [bot])

  useLayoutEffect(() => {
    committed.current = { teamId, bot: forBot, draft, dirty, seen }
    enqueueRef.current = enqueue
    onEditedRef.current = onEdited
  })

  // Read only while nothing is being typed; picking a style saves at once, like leaving the box.
  const personality = useBotPersona(teamId, !dirty, draft, (next) => {
    setDirty(true)
    setDraft(next)
    void save(next)
  })

  async function save(next: string) {
    if (next === instructions) {
      setDirty(false)

      return
    }

    // The panel may go away in the same turn as blur; the snapshot must not save it again.
    committed.current = { ...committed.current, dirty: false, draft: next }
    await enqueue(async () => {
      try {
        await saveBotInstructionText(teamId, bot, next)
        setDirty(false)
        onEdited()
      } catch (error) {
        committed.current = { ...committed.current, dirty: true }
        setDirty(true)
        toast.apiError(t('Could not save Bot'), error)
      }
    })
  }

  return (
    <div className="flex flex-col gap-4">
      <SettingsGroup
        title={t('Instructions')}
        hint={t('Markdown. {name} follows these from its next turn.', { name: title })}
      >
        <BotPersonaField
          value={personality.persona}
          onChange={(next) => void personality.choose(next)}
          disabled={personality.busy}
          overBy={personality.overBy}
        />
        <textarea
          aria-label={t('Instructions')}
          value={draft}
          readOnly={personality.busy}
          placeholder={t('Tell this Bot how to work…')}
          onChange={(event) => {
            setDirty(true)
            setDraft(event.target.value)
          }}
          onBlur={() => void save(draft)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') event.stopPropagation()
          }}
          className="block min-h-[140px] w-full resize-y rounded-md border border-line-control bg-main px-2.5 py-2 font-mono text-[12.5px] leading-5 text-main outline-none focus:border-line-focus placeholder:text-tertiary"
        />
      </SettingsGroup>
      <BotTriggers teamId={teamId} sessionId={bot} name={title} onEdit={onEditTrigger} />
    </div>
  )
}
