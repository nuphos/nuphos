import { ipcRenderer } from 'electron'

import type { GeneralAccess } from '../../src/api/agent-types'

export const sessionAccessApi = {
  agentGetSessionResources: (sessionId: string, teamId: string) =>
    ipcRenderer.invoke('agent:getSessionResources', sessionId, teamId),
  agentUnlinkSessionResource: (sessionId: string, teamId: string, resourceId: string) =>
    ipcRenderer.invoke('agent:unlinkSessionResource', sessionId, teamId, resourceId),
  agentGetConversationParticipants: (sessionId: string, teamId?: string) =>
    ipcRenderer.invoke('agent:getConversationParticipants', sessionId, teamId),
  agentInviteConversationParticipants: (
    sessionId: string,
    teamId: string,
    userIds: string[],
    grantComputerUse: boolean,
  ) =>
    ipcRenderer.invoke(
      'agent:inviteConversationParticipants',
      sessionId,
      teamId,
      userIds,
      grantComputerUse,
    ),
  agentSetConversationGeneralAccess: (
    sessionId: string,
    teamId: string,
    generalAccess: GeneralAccess,
  ) => ipcRenderer.invoke('agent:setConversationGeneralAccess', sessionId, teamId, generalAccess),
  agentRemoveConversationParticipant: (sessionId: string, teamId: string, userId: string) =>
    ipcRenderer.invoke('agent:removeConversationParticipant', sessionId, teamId, userId),
  agentSetGroupPhoto: (sessionId: string, image: Uint8Array | null, teamId: string) =>
    ipcRenderer.invoke('agent:setGroupPhoto', sessionId, image, teamId),
  agentUploadConversationAvatar: (sessionId: string, image: Uint8Array, teamId?: string) =>
    ipcRenderer.invoke('agent:uploadConversationAvatar', sessionId, image, teamId),
  agentSetBotInstructions: (sessionId: string, instructions: string, teamId?: string) =>
    ipcRenderer.invoke('agent:setBotInstructions', sessionId, instructions, teamId),
  agentResolveBotPersona: (instructions: string, persona?: string, teamId?: string) =>
    ipcRenderer.invoke('agent:resolveBotPersona', instructions, persona, teamId),
  agentGetUnavailableBotAvatars: (teamId: string) =>
    ipcRenderer.invoke('agent:getUnavailableBotAvatars', teamId),
}
