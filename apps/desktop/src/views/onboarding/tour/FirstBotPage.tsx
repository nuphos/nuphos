import { useEffect, useRef, useState } from 'react'

import clsx from 'clsx'

import { AgentProviderIcon } from '../../../components/agent/panel/icons'
import { Button } from '../../../components/ui/button'
import { useLocalRuntimeState } from '../../../hooks/useLocalRuntimeState'
import { t } from '../../../i18n'
import { agentProvider } from '../../../types/runtime'

import { resolveOwnTeam, starterRuntime } from './claimComputer'
import { FacePicker } from './ClaimParts'
import { createStarterBot, defaultBotName } from './createStarterBot'
import { faceSrc, randomFace } from './faces'
import { useSequence } from './sequence'
import { localStarterDevice, starterChoices } from './starterSelection'
import { TourLayout } from './TourLayout'

import type { StarterChoice, StarterRuntime } from './starterSelection'
import type { TourTool } from './tools'
import type { AtlasTeam } from '../../../types'

/**
 * A face, a name and a runtime for the first Bot. The runtime starts as this computer's best
 * signed-in one (Claude Code, Codex, Grok Build), else OpenCode on the computer from Nuphos, which
 * is always on the list when there is one, and waited for behind the "setting up" state. With
 * neither, it goes on to the team without a Bot.
 */
export function FirstBotPage({
  boxAvailable,
  picks,
  onCreateWorkspace,
  onStarted,
  onFinish,
}: {
  boxAvailable: boolean
  picks: readonly TourTool[]
  onCreateWorkspace: (name: string) => Promise<AtlasTeam>
  /** Create was pressed; the team may exist from here on. */
  onStarted: () => void
  onFinish: (teamId: string, channelId?: string) => void
}) {
  const { revealed } = useSequence(() => [[0.3, () => {}]])
  const [face, setFace] = useState(randomFace)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelled = useRef(false)
  const team = useRef<string | undefined>(undefined)
  const runtime = useRef<StarterRuntime | undefined>(undefined)
  const suggested = defaultBotName(face)
  const local = useLocalRuntimeState()
  const choices = starterChoices(local, boxAvailable)
  const [picked, setPicked] = useState<StarterChoice | null>(null)
  // Until one is picked, the first: this computer's best runtime, else OpenCode.
  const choice = picked && choices.includes(picked) ? picked : choices.at(0)
  // What the button says and what Create does both follow this one value.
  const startsBot = boxAvailable || localStarterDevice(local) !== undefined

  useEffect(() => {
    // StrictMode mounts twice in development; the second mount is the live one.
    cancelled.current = false

    return () => {
      cancelled.current = true
    }
  }, [])

  // A retry goes on from the team and runtime already found.
  const create = async () => {
    if (creating) return
    setCreating(true)
    setError(null)
    onStarted()
    try {
      team.current ??= await resolveOwnTeam(onCreateWorkspace)

      if (!startsBot) {
        if (!cancelled.current) onFinish(team.current)

        return
      }
      runtime.current ??= await starterRuntime(team.current, () => cancelled.current, choice)
      const channelId = await createStarterBot({
        teamId: team.current,
        runtime: runtime.current,
        name: name.trim() || suggested,
        avatar: face,
        picks,
      })

      if (!cancelled.current) onFinish(team.current, channelId)
    } catch {
      if (cancelled.current) return
      setError(t('Could not finish setting up the Bot. Retry to continue.'))
      setCreating(false)
    }
  }

  const startLabel = startsBot ? t('Create') : t('Continue to your team')
  const idleLabel = error ? t('Retry') : startLabel
  const submitLabel = creating ? t('Setting up your Bot…') : idleLabel

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        void create()
      }}
    >
      <TourLayout
        title={t('Name your first Bot')}
        subtitle={t('You can change its face and name anytime.')}
        revealed={revealed}
        note={error && <p className="max-w-sm text-[12.5px] text-attention">{error}</p>}
        actions={
          <Button type="submit" disabled={creating}>
            {submitLabel}
          </Button>
        }
        art={
          <div className="flex w-full flex-col items-center gap-6">
            <div className="flex flex-col items-center gap-5">
              <img
                src={faceSrc(face)}
                alt={t('Your first Bot’s face')}
                className="size-[104px] rounded-full bg-surface-sunken object-contain"
              />
              <input
                autoFocus
                aria-label={t('Bot name')}
                maxLength={120}
                value={name}
                placeholder={suggested}
                disabled={creating}
                onChange={(event) => setName(event.target.value)}
                className="h-12 w-60 rounded-full border border-line-control bg-surface-raised px-4 text-center text-[17px] font-semibold text-primary outline-none placeholder:text-tertiary focus:border-line-focus"
              />
            </div>
            {startsBot && choice && (
              <RuntimePicker
                choices={choices}
                value={choice}
                disabled={creating}
                onPick={setPicked}
              />
            )}
            <div className="w-full" inert={creating}>
              <FacePicker face={face} onPick={setFace} />
            </div>
          </div>
        }
      />
    </form>
  )
}

/** Where the first Bot works: one of this computer's runtimes, or OpenCode on the free computer. */
function RuntimePicker({
  choices,
  value,
  disabled,
  onPick,
}: {
  choices: readonly StarterChoice[]
  value: StarterChoice
  disabled: boolean
  onPick: (choice: StarterChoice) => void
}) {
  return (
    <div role="radiogroup" aria-label={t('Runtime')} className="flex flex-wrap justify-center gap-2">
      {choices.map((choice) => {
        const selected = choice === value

        return (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onPick(choice)}
            className={clsx(
              'flex items-center gap-2 rounded-full border px-3.5 py-2 text-left text-[13px] text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-focus',
              selected ? 'border-line-focus bg-surface-raised' : 'border-line-control hover:bg-state-hover',
            )}
          >
            <AgentProviderIcon provider={choice} className="h-4 w-4" aria-hidden />
            <span className="font-medium">{agentProvider(choice).label}</span>
            <span className="text-[12px] text-tertiary">
              {choice === 'opencode' ? t('Free computer from us') : t('This computer')}
            </span>
          </button>
        )
      })}
    </div>
  )
}
