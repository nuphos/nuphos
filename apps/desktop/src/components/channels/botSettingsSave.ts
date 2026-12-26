import { useRef } from 'react'

import { api } from '../../api'
import { pickAgentAvatar } from '../../lib/agentAvatarChoices'
import { botAvatarName } from '../../lib/botAvatars'
import { announceChatTitle } from '../../lib/chatTitleEvents'
import { queryClient } from '../../lib/query/client'
import { setChatInstructions } from '../sidebar/agentSessions'

import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type { BotAvatarFile } from '../../lib/botAvatars'

type Face = { avatar: string | null | undefined; background: string }

/** Saves run one after another, so a name and a face picked together cannot pass each other. */
export function useSaveQueue() {
  const tail = useRef(Promise.resolve())

  return (job: () => Promise<void>) => {
    tail.current = tail.current.then(job, job)

    return tail.current
  }
}

export function renameBot(teamId: string, bot: string, name: string) {
  return api.agentRenameConversation(bot, name, teamId).then((result) => {
    announceChatTitle({ sessionId: bot, teamId, title: result.title })
  })
}

/** Writes a character and tint when either differs from what the Bot wears now. */
export function saveBotFace(
  bot: { teamId: string; id: string },
  current: Face,
  next: { avatar: BotAvatarFile; background: BotAvatarBackground },
) {
  const avatar = botAvatarName(next.avatar)

  if (avatar === current.avatar && next.background === current.background) return Promise.resolve()

  return pickAgentAvatar(
    bot.id,
    avatar,
    () => api.agentSetConversationAvatar(bot.id, avatar, bot.teamId, next.background),
    next.background,
  )
}

export function saveBotInstructionText(teamId: string, bot: string, instructions: string) {
  return api
    .agentSetBotInstructions(bot, instructions, teamId)
    .then((saved) => setChatInstructions(queryClient, teamId, bot, saved.instructions))
}
