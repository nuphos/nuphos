import { Monitor, Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { openSessionDesktop } from '../../app/workspace/openSessionDesktop'
import { useCurrentUser } from '../../hooks/useCurrentUser'
import { t } from '../../i18n'
import { agentAvatarBackground, useAgentAvatarPick } from '../../lib/agentAvatarChoices'
import { trustedAvatarURL } from '../../lib/avatarUrl'
import { botAvatarBackground } from '../../lib/botAvatarBackgrounds'
import { botAvatarFile, botAvatarName } from '../../lib/botAvatars'
import { takeBotFaceAsk, useBotFaceAsks } from '../../lib/botDetailsPanel'
import { queryClient } from '../../lib/query/client'
import { queryKeys } from '../../lib/query/keys'
import { uploadBotAvatar } from '../../lib/uploadBotAvatar'
import { AgentProviderIcon } from '../agent/panel/icons'
import { PublicBotField } from '../agent/PublicBotField'
import { sectionClass } from '../agent/summary/ChatSummaryRows'
import { usePickableBotFaces } from '../agent/usePickableBotFaces'
import { useTeamDirectory } from '../agent/useTeamDirectory'
import { Button } from '../ui/button'
import { toast } from '../ui/toast'

import { BotFacePicker } from './BotFacePicker'
import { renameBot, saveBotFace, useSaveQueue } from './botSettingsSave'

import type { AgentFace } from '../../api/agent-types'
import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type { BotAvatarFile } from '../../lib/botAvatars'

/**
 * The owner's name and face. The picture opens a carousel; instructions sit further down.
 */
export function BotSettingsFields({
  teamId,
  bot,
  title,
  agent,
  onOpenTask,
  canOpenDesktop,
  onEdited,
}: {
  teamId: string
  bot: string
  title: string
  agent?: AgentFace
  onOpenTask?: () => void
  canOpenDesktop: boolean
  onEdited: () => void
}) {
  const currentAvatar = useAgentAvatarPick(bot)
  const photo = trustedAvatarURL(currentAvatar)
  const storedAvatar = photo ? undefined : botAvatarFile(bot, currentAvatar)
  const storedBackground = botAvatarBackground(agentAvatarBackground(bot))
  const [picked, setPicked] = useState<BotAvatarFile | undefined>()
  const [background, setBackground] = useState<BotAvatarBackground | undefined>()
  const [forBot, setForBot] = useState(bot)
  const [name, setName] = useState(title)
  const [editingName, setEditingName] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const skipNameSave = useRef(false)
  const enqueue = useSaveQueue()
  const faceAsks = useBotFaceAsks()
  const [seenFaceAsks, setSeenFaceAsks] = useState(faceAsks)
  const [faceRequest, setFaceRequest] = useState(0)

  if (faceAsks !== seenFaceAsks) {
    setSeenFaceAsks(faceAsks)
    if (takeBotFaceAsk(bot)) setFaceRequest(faceAsks)
  }

  // A different Bot must not keep the previous one's unsaved face or name.
  if (forBot !== bot) {
    setForBot(bot)
    setPicked(undefined)
    setBackground(undefined)
    setName(title)
    setEditingName(false)
  }

  useEffect(() => {
    if (!editingName) return
    nameRef.current?.focus()
    nameRef.current?.select()
  }, [editingName])

  const avatar = picked ?? storedAvatar
  const tint = background ?? storedBackground
  const carousel = avatar ?? botAvatarFile(bot, currentAvatar)
  const faces = usePickableBotFaces(teamId, [
    botAvatarName(storedAvatar ?? botAvatarFile(bot, currentAvatar)),
  ])

  function faceNow() {
    const avatarName = photo || !storedAvatar ? currentAvatar : botAvatarName(storedAvatar)

    return { avatar: avatarName, background: storedBackground }
  }

  function fail(error: unknown) {
    toast.apiError(t('Could not save Bot'), error)
  }

  async function saveName(nextTitle: string) {
    const next = nextTitle.trim()

    if (!next || next === title) {
      setName(title)

      return
    }
    await enqueue(async () => {
      try {
        await renameBot(teamId, bot, next)
        onEdited()
      } catch (error) {
        fail(error)
        setName(title)
      }
    })
  }

  function saveFace(nextAvatar: BotAvatarFile | undefined, nextBackground: BotAvatarBackground) {
    if (!nextAvatar) return
    void enqueue(async () => {
      try {
        await saveBotFace({ teamId, id: bot }, faceNow(), {
          avatar: nextAvatar,
          background: nextBackground,
        })
        onEdited()
      } catch (error) {
        fail(error)
      }
    })
  }

  async function upload(image: Uint8Array) {
    try {
      await uploadBotAvatar(bot, image, teamId)
      setPicked(undefined)
      onEdited()
    } catch (error) {
      fail(error)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className={`${sectionClass} flex flex-col gap-3`}>
        <div className="flex items-center gap-2.5 pr-7">
          <BotFacePicker
            file={carousel}
            photo={picked ? undefined : photo}
            background={tint}
            faces={faces}
            requestedOpen={faceRequest}
            onPick={(next, nextBackground) => {
              setPicked(next)
              setBackground(nextBackground)
              saveFace(next, nextBackground)
            }}
            onUpload={upload}
          />
          <div className="group/name flex min-w-0 flex-1 items-center gap-1">
            {editingName ? (
              <input
                ref={nameRef}
                aria-label={t('Name')}
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={() => {
                  if (skipNameSave.current) {
                    skipNameSave.current = false
                    setName(title)
                    setEditingName(false)

                    return
                  }
                  void saveName(name).then(() => setEditingName(false))
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') event.stopPropagation()
                  if (event.key === 'Escape') {
                    skipNameSave.current = true
                    event.currentTarget.blur()
                  }
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    event.currentTarget.blur()
                  }
                }}
                className="min-w-0 flex-1 rounded-md border border-line-control bg-main px-2.5 py-1.5 text-[13px] font-semibold text-main outline-none focus:border-line-focus"
              />
            ) : (
              <>
                <span className="min-w-0 truncate text-[13px] font-semibold text-main">
                  {title}
                </span>
                <button
                  type="button"
                  aria-label={t('Edit')}
                  onClick={() => {
                    setName(title)
                    setEditingName(true)
                  }}
                  className="rounded p-0.5 text-tertiary opacity-0 outline-none group-hover/name:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  <Pencil className="size-3" />
                </button>
              </>
            )}
          </div>
        </div>
        {(onOpenTask ?? canOpenDesktop) && (
          <div className="flex flex-wrap gap-2">
            {onOpenTask && (
              <Button variant="secondary" size="sm" title={t('Open session')} onClick={onOpenTask}>
                <AgentProviderIcon provider={agent?.provider} className="size-3.5" />
                {t('Task')}
              </Button>
            )}
            {canOpenDesktop && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  openSessionDesktop(teamId, bot, api.openSessionDesktop).catch((error: unknown) =>
                    toast.apiError(t('Could not open the desktop'), error),
                  )
                }}
              >
                <Monitor className="size-3.5" />
                {t('Desktop')}
              </Button>
            )}
          </div>
        )}
      </div>
      <BotPublicSetting teamId={teamId} bot={bot} />
    </div>
  )
}

/** Whether teammates may add this Bot. Hidden until the directory says, and saved as it changes. */
function BotPublicSetting({ teamId, bot }: { teamId: string; bot: string }) {
  const viewerId = useCurrentUser()?.id
  const directory = useTeamDirectory(teamId)
  const saved = directory
    ?.find((member) => member.id === viewerId)
    ?.bots.find((row) => row.sessionId === bot)?.public
  const [forBot, setForBot] = useState(bot)
  const [draft, setDraft] = useState<boolean | undefined>()

  if (forBot !== bot) {
    setForBot(bot)
    setDraft(undefined)
  }

  const shown = draft ?? saved

  if (shown === undefined) return null

  return (
    <PublicBotField
      checked={shown}
      onChange={(next) => {
        setDraft(next)
        void api
          .agentSetBotPublic(bot, teamId, next)
          .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.teamDirectory(teamId) }))
          .catch((error: unknown) => {
            setDraft(undefined)
            toast.apiError(t('Could not save Bot'), error)
          })
      }}
    />
  )
}
