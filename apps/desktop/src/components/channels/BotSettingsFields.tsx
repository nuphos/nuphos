import { clsx } from 'clsx'
import { Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { useCurrentUser } from '../../hooks/useCurrentUser'
import { t } from '../../i18n'
import {
  agentAvatarBackground,
  agentAvatarPick,
  useAgentAvatarBackground,
  useAgentAvatarPick,
} from '../../lib/agentAvatarChoices'
import { trustedAvatarURL } from '../../lib/avatarUrl'
import { botAvatarBackground } from '../../lib/botAvatarBackgrounds'
import { botAvatarFile, botAvatarName } from '../../lib/botAvatars'
import { takeBotFaceAsk, useBotFaceAsk } from '../../lib/botDetailsPanel'
import { isImeEnter } from '../../lib/imeEnter'
import { queryClient } from '../../lib/query/client'
import { queryKeys } from '../../lib/query/keys'
import { uploadBotAvatar } from '../../lib/uploadBotAvatar'
import { AgentAvatar } from '../agent/AgentAvatar'
import { PublicBotField } from '../agent/PublicBotField'
import { sectionClass } from '../agent/summary/ChatSummaryRows'
import { usePickableBotFaces } from '../agent/usePickableBotFaces'
import { useTeamDirectory } from '../agent/useTeamDirectory'
import { toast } from '../ui/toast'

import { BotFacePicker } from './BotFacePicker'
import { renameBot, saveBotFace, useSaveQueue } from './botSettingsSave'

import type { AgentFace } from '../../api/agent-types'
import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type { BotAvatarFile } from '../../lib/botAvatars'

/** The owner's face and name, edited in place. The face opens a carousel. */
export function BotSettingsFields({
  teamId,
  bot,
  title,
  agent,
  onEdited,
}: {
  teamId: string
  bot: string
  title: string
  agent?: AgentFace
  onEdited: () => void
}) {
  const currentAvatar = useAgentAvatarPick(bot)
  const photo = trustedAvatarURL(currentAvatar)
  const file = botAvatarFile(bot, currentAvatar)
  const background = botAvatarBackground(useAgentAvatarBackground(bot))
  const [name, setName] = useState(title)
  const [editingName, setEditingName] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const skipNameSave = useRef(false)
  const enqueue = useSaveQueue()
  const faceRequest = useBotFaceAsk(bot)

  // The picker has opened by now; dropping the ask keeps a later mount from opening it again.
  useEffect(() => {
    if (faceRequest) takeBotFaceAsk(bot)
  }, [bot, faceRequest])

  useEffect(() => {
    if (!editingName) return
    nameRef.current?.focus()
    nameRef.current?.select()
  }, [editingName])

  const faces = usePickableBotFaces(teamId, [botAvatarName(file)])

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

  function saveFace(nextAvatar: BotAvatarFile, nextBackground: BotAvatarBackground) {
    void enqueue(async () => {
      // Read when the save starts, after any save queued before it.
      const worn = agentAvatarPick(bot)
      const current = {
        avatar: trustedAvatarURL(worn) ? worn : botAvatarName(botAvatarFile(bot, worn)),
        background: botAvatarBackground(agentAvatarBackground(bot)),
      }

      try {
        await saveBotFace({ teamId, id: bot }, current, {
          avatar: nextAvatar,
          background: nextBackground,
        })
        onEdited()
      } catch (error) {
        fail(error)
      }
    })
  }

  // In turn with the other saves. A failure is the crop dialog's to show, with the crop still
  // there to retry.
  function upload(image: Uint8Array) {
    return enqueue(async () => {
      await uploadBotAvatar(bot, image, teamId)
      onEdited()
    })
  }

  return (
    <>
      <BotFacePicker
        file={file}
        photo={photo}
        background={background}
        faces={faces}
        requestedOpen={faceRequest}
        onPick={saveFace}
        onUpload={upload}
      >
        <AgentAvatar
          agentId={bot}
          avatar={agent?.avatar ?? file}
          avatarBackground={background}
          provider={agent?.provider}
          size={56}
        />
      </BotFacePicker>
      <div className="mt-2.5 flex w-full justify-center px-6">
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
              if (event.key === 'Enter' && !isImeEnter(event.nativeEvent)) {
                event.preventDefault()
                event.currentTarget.blur()
              }
            }}
            className="min-w-0 flex-1 rounded-md border border-line-control bg-main px-2.5 py-1 text-center text-[15px] font-semibold text-main outline-none focus:border-line-focus"
          />
        ) : (
          // The pencil hangs outside the name, so the name stays centred under the face.
          <div className="group/name relative min-w-0">
            <p className="line-clamp-2 text-[15px] font-semibold break-words text-main">{title}</p>
            <div className="absolute top-1/2 left-full -translate-y-1/2 pl-1">
              <button
                type="button"
                aria-label={t('Edit')}
                onClick={() => {
                  setName(title)
                  setEditingName(true)
                }}
                className="block rounded p-0.5 text-tertiary opacity-0 outline-none group-hover/name:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-line-focus"
              >
                <Pencil className="size-3" />
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  )
}

/** Whether teammates may add this Bot. Hidden until the directory says, and saved as it changes. */
export function BotPublicSetting({ teamId, bot }: { teamId: string; bot: string }) {
  const viewerId = useCurrentUser()?.id
  // A cached list may predate the Bot, which would leave the setting out.
  const directory = useTeamDirectory(teamId, true, 'always')
  const saved = directory
    ?.find((member) => member.id === viewerId)
    ?.bots.find((row) => row.sessionId === bot)?.public
  const [draft, setDraft] = useState<boolean | undefined>()

  const shown = draft ?? saved

  if (shown === undefined) return null

  return (
    // The option's own label is the card's title.
    <section
      aria-label={t('Public')}
      className={clsx(sectionClass, '[&_label]:font-medium [&_label]:text-main')}
    >
      <PublicBotField
        checked={shown}
        onChange={(next) => {
          setDraft(next)
          void api
            .agentSetBotPublic(bot, teamId, next)
            .then(() =>
              queryClient.invalidateQueries({ queryKey: queryKeys.teamDirectory(teamId) }),
            )
            .catch((error: unknown) => {
              setDraft(undefined)
              toast.apiError(t('Could not save Bot'), error)
            })
        }}
      />
    </section>
  )
}
