import { ipcRenderer } from 'electron'

import type {
  BotImportSelection,
  BotImportSource,
  BotImportStart,
  BotImportTarget,
  StarterBotOptions,
} from '../../src/api/bot-import-types'
import type { EntityRef } from '../../src/api/entity-ref-types'

export const channelsApi = {
  agentGetBotImportStatus: (target: BotImportTarget, id: string) =>
    ipcRenderer.invoke('agent:getBotImportStatus', target, id),
  agentPreviewStarterBot: (target: BotImportTarget, options: StarterBotOptions) =>
    ipcRenderer.invoke('agent:previewStarterBot', target, options),
  agentChooseBotImport: (
    target: BotImportStart,
    newCopy?: boolean | string,
    template?: { id: string; version: string },
  ) => ipcRenderer.invoke('agent:chooseBotImport', target, newCopy, template),
  agentListBotTemplates: () => ipcRenderer.invoke('agent:listBotTemplates'),
  agentApplyBotImport: (target: BotImportTarget, id: string, selection: BotImportSelection) =>
    ipcRenderer.invoke('agent:applyBotImport', target, id, selection),
  agentSaveBotExportSkill: (source: BotImportSource) =>
    ipcRenderer.invoke('agent:saveBotExportSkill', source),
  agentCreateChannel: (teamId: string, group?: boolean, title?: string) =>
    ipcRenderer.invoke('agent:createChannel', teamId, group, title),
  agentCreateBot: (
    teamId: string,
    bot?: {
      onboarding?: boolean
      starter?: 'coordinate'
      locale?: string
      title?: string
      avatar?: string
      background?: string
      runtimeId?: string
      agentRuntime?: string
      runtimeLabel?: string
      public?: boolean
      persona?: 'gentle' | 'professional' | 'concise' | 'coach' | 'cheeky'
    },
  ) => ipcRenderer.invoke('agent:createBot', teamId, bot),
  agentGetTeamDirectory: (teamId: string) => ipcRenderer.invoke('agent:getTeamDirectory', teamId),
  agentResolveEntityRefs: (teamId: string, refs: EntityRef[]) =>
    ipcRenderer.invoke('agent:resolveEntityRefs', teamId, refs),
  agentSetBotPublic: (sessionId: string, teamId: string, isPublic: boolean) =>
    ipcRenderer.invoke('agent:setBotPublic', sessionId, teamId, isPublic),
  agentListBotPinnedBoards: (botId: string, teamId: string) =>
    ipcRenderer.invoke('agent:listBotPinnedBoards', botId, teamId),
  agentSetBotPinnedBoard: (botId: string, teamId: string, boardId: string, pinned: boolean) =>
    ipcRenderer.invoke('agent:setBotPinnedBoard', botId, teamId, boardId, pinned),
  agentListBotGuestChats: (botId: string, teamId: string) =>
    ipcRenderer.invoke('agent:listBotGuestChats', botId, teamId),
  agentReadBotGuestChat: (botId: string, chatId: string, teamId: string) =>
    ipcRenderer.invoke('agent:readBotGuestChat', botId, chatId, teamId),
  agentStartBotOnboarding: (sessionId: string, teamId: string, channelId: string) =>
    ipcRenderer.invoke('agent:startBotOnboarding', sessionId, teamId, channelId),
  agentWaitForRunEnd: (args: { sessionId: string; teamId: string; streamId: string }) =>
    ipcRenderer.invoke('agent:waitForRunEnd', args),
  agentStopWaitingForRunEnd: (streamId: string) =>
    ipcRenderer.invoke('agent:stopWaitingForRunEnd', streamId),
  agentMakeBot: (sessionId: string, teamId: string) =>
    ipcRenderer.invoke('agent:makeBot', sessionId, teamId),
  agentListChannelMentions: (teamId: string) =>
    ipcRenderer.invoke('agent:listChannelMentions', teamId),
  agentListChannelAgents: (channelId: string, teamId: string) =>
    ipcRenderer.invoke('agent:listChannelAgents', channelId, teamId),
  agentAddChannelAgent: (channelId: string, teamId: string, agentSessionId: string) =>
    ipcRenderer.invoke('agent:addChannelAgent', channelId, teamId, agentSessionId),
  agentRemoveChannelAgent: (channelId: string, teamId: string, agentSessionId: string) =>
    ipcRenderer.invoke('agent:removeChannelAgent', channelId, teamId, agentSessionId),
  agentNotifyMention: (args: {
    messageId: string
    byBot?: boolean
    title: string
    body: string
    sessionId: string
    teamId?: string
  }) => ipcRenderer.invoke('agent:notifyMention', args),
  agentNotifyBotPost: (args: {
    activitySeq: number
    title: string
    body: string
    sessionId: string
    teamId?: string
  }) => ipcRenderer.invoke('agent:notifyBotPost', args),
  agentPostChannelMessage: (
    channelId: string,
    teamId: string,
    text: string,
    id: string,
    upload?: string,
    mentions?: string[],
    replyTo?: string,
  ) =>
    ipcRenderer.invoke(
      'agent:postChannelMessage',
      channelId,
      teamId,
      text,
      id,
      upload,
      mentions,
      replyTo,
    ),
}
