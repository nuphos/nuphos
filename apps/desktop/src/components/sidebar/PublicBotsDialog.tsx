import { Loader2 } from 'lucide-react'
import { useState } from 'react'

import { useCurrentUser } from '../../hooks/useCurrentUser'
import { t } from '../../i18n'
import { PersonFace } from '../agent/PersonFace'
import { useTeamDirectory } from '../agent/useTeamDirectory'
import { Avatar } from '../Avatar'
import { openChatWithBot } from '../channels/botChannel'
import { Modal } from '../Modal'
import { toast } from '../ui/toast'

import type { TeamDirectoryMember } from '../../api/bot-directory-types'

/** Teammates' public Bots, each with who owns it; the viewer's own Bots are already in Bots. */
function publicBots(directory: TeamDirectoryMember[], viewerId: string) {
  return directory
    .filter((member) => member.id !== viewerId)
    .flatMap((owner) => owner.bots.filter((bot) => bot.public).map((bot) => ({ bot, owner })))
}

/**
 * The team's public Bots as a list: picking one opens the 1:1 chat the viewer
 * has with it, made the first time, so picking it again never makes a second.
 */
export function PublicBotsDialog({
  teamId,
  title,
  onClose,
  onOpened,
}: {
  teamId: string
  title: string
  onClose: () => void
  onOpened: (sessionId: string) => void
}) {
  const viewerId = useCurrentUser()?.id ?? ''
  const directory = useTeamDirectory(teamId)
  const [opening, setOpening] = useState<string | null>(null)
  const bots = directory ? publicBots(directory, viewerId) : null

  async function open(botId: string) {
    if (opening) return
    setOpening(botId)
    try {
      onOpened(await openChatWithBot(teamId, botId))
    } catch (err) {
      toast.apiError(t('Could not open the chat'), err)
      setOpening(null)
    }
  }

  return (
    <Modal open title={title} appearance="prompt" width={440} onClose={onClose}>
      <div className="titlebar-no-drag flex flex-col gap-2 px-5 pt-1 pb-5">
        <p className="px-1 text-[12px] text-tertiary">
          {t('Pick a Bot a teammate made public to chat with it one-on-one.')}
        </p>
        {!bots && (
          <div className="flex justify-center py-6 text-tertiary">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        )}
        {bots?.length === 0 && (
          <p className="px-1 py-6 text-center text-[13px] text-tertiary">
            {t('No teammate has made a Bot public yet.')}
          </p>
        )}
        {bots && bots.length > 0 && (
          <ul className="-mx-1 flex max-h-[320px] flex-col gap-0.5 overflow-y-auto">
            {bots.map(({ bot, owner }) => (
              <li key={bot.sessionId}>
                <button
                  type="button"
                  data-public-bot={bot.sessionId}
                  disabled={opening !== null}
                  onClick={() => void open(bot.sessionId)}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-state-hover disabled:opacity-60"
                >
                  <PersonFace
                    person={{
                      id: bot.sessionId,
                      name: bot.name,
                      email: '',
                      agent: { avatar: bot.avatar },
                    }}
                    size={32}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-[13px] text-main">{bot.name}</span>
                    <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-tertiary">
                      <Avatar
                        src={owner.avatarURL}
                        name={owner.name}
                        size={14}
                        className="rounded-full"
                      />
                      <span className="truncate">{owner.name}</span>
                    </span>
                  </span>
                  {opening === bot.sessionId && (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-tertiary" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {bots && bots.length > 0 && (
          <p className="px-1 text-[12px] text-tertiary">
            {t('The Bot’s owner can view this chat.')}
          </p>
        )}
      </div>
    </Modal>
  )
}
