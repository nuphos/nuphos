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
  const enqueue = useSaveQueue()
  // The text on its way to the server, if any.
  const queued = useRef<string | null>(null)
  // The latest render, read after a save lands and when the panel goes away.
  const latest = useRef({ teamId, bot, draft, dirty, instructions, enqueue, onEdited })

  if (seen !== instructions && !dirty) {
    setSeen(instructions)
    setDraft(instructions)
  }

  useLayoutEffect(() => {
    latest.current = { teamId, bot, draft, dirty, instructions, enqueue, onEdited }
  })

  useLayoutEffect(
    () => () => {
      const last = latest.current

      if (!last.dirty || last.draft === (queued.current ?? last.instructions)) return
      void last.enqueue(async () => {
        try {
          await saveBotInstructionText(last.teamId, last.bot, last.draft)
          last.onEdited()
        } catch (error) {
          toast.apiError(t('Could not save Bot'), error)
        }
      })
    },
    [],
  )

  // Read only while nothing is being typed; picking a style saves at once, like leaving the box.
  const personality = useBotPersona(teamId, !dirty, draft, (next) => {
    setDirty(true)
    setDraft(next)
    void save(next)
  })

  async function save(next: string) {
    // A picked style calls this from an earlier render, so read the latest instructions.
    if (next === (queued.current ?? latest.current.instructions)) {
      if (queued.current === null) setDirty(false)

      return
    }

    queued.current = next
    await enqueue(async () => {
      try {
        await saveBotInstructionText(teamId, bot, next)
        onEdited()
        // Text typed since is still unsaved: leave it in the box.
        if (queued.current === next && latest.current.draft === next) setDirty(false)
      } catch (error) {
        setDirty(true)
        toast.apiError(t('Could not save Bot'), error)
      } finally {
        if (queued.current === next) queued.current = null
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
