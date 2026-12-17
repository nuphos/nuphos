import { api } from '../api'

import { receiveAgentAvatars } from './agentAvatarChoices'

/** Uploads `image` as the Bot's face and shows it everywhere once the server has it. */
export async function uploadBotAvatar(botId: string, image: Uint8Array, teamId: string) {
  const requestedAt = Date.now()
  const { avatar } = await api.agentUploadConversationAvatar(botId, image, teamId)

  receiveAgentAvatars([{ sessionId: botId, avatar }], requestedAt)
}
