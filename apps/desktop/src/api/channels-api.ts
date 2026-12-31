import { receiveAgentAvatars } from '../lib/agentAvatarChoices.ts'
import type { BotImportSource } from './bot-import-types'

export const channelsApi = {
  agentGetBotImportStatus: (...args: Parameters<typeof window.api.agentGetBotImportStatus>) =>
    window.api.agentGetBotImportStatus(...args),
  agentPreviewStarterBot: (...args: Parameters<typeof window.api.agentPreviewStarterBot>) =>
    window.api.agentPreviewStarterBot(...args),
  agentChooseBotImport: (...args: Parameters<typeof window.api.agentChooseBotImport>) =>
    window.api.agentChooseBotImport(...args),
  agentListBotTemplates: () => window.api.agentListBotTemplates(),
  agentApplyBotImport: (...args: Parameters<typeof window.api.agentApplyBotImport>) =>
    window.api.agentApplyBotImport(...args),
  agentSaveBotExportSkill: (source: BotImportSource) => window.api.agentSaveBotExportSkill(source),
  agentCreateChannel: (teamId: string, group?: boolean, title?: string) =>
    window.api.agentCreateChannel(teamId, group, title),
  agentCreateBot: (teamId: string, bot?: Parameters<typeof window.api.agentCreateBot>[1]) =>
    window.api.agentCreateBot(teamId, bot),
  agentGetTeamDirectory: (teamId: string) => window.api.agentGetTeamDirectory(teamId),
  agentResolveEntityRefs: (...args: Parameters<typeof window.api.agentResolveEntityRefs>) =>
    window.api.agentResolveEntityRefs(...args),
  agentSetBotPublic: (sessionId: string, teamId: string, isPublic: boolean) =>
    window.api.agentSetBotPublic(sessionId, teamId, isPublic),
  agentListBotPinnedBoards: (botId: string, teamId: string) =>
    window.api.agentListBotPinnedBoards(botId, teamId),
  agentSetBotPinnedBoard: (botId: string, teamId: string, boardId: string, pinned: boolean) =>
    window.api.agentSetBotPinnedBoard(botId, teamId, boardId, pinned),
  agentListBotGuestChats: (botId: string, teamId: string) =>
    window.api.agentListBotGuestChats(botId, teamId),
  agentReadBotGuestChat: (botId: string, chatId: string, teamId: string) =>
    window.api.agentReadBotGuestChat(botId, chatId, teamId),
  agentStartBotOnboarding: (sessionId: string, teamId: string, channelId: string) =>
    window.api.agentStartBotOnboarding(sessionId, teamId, channelId),
  agentMakeBot: (sessionId: string, teamId: string) => window.api.agentMakeBot(sessionId, teamId),
  agentListChannelMentions: (teamId: string) => window.api.agentListChannelMentions(teamId),
  agentNotifyMention: (args: Parameters<typeof window.api.agentNotifyMention>[0]) =>
    window.api.agentNotifyMention(args),
  agentNotifyBotPost: (args: Parameters<typeof window.api.agentNotifyBotPost>[0]) =>
    window.api.agentNotifyBotPost(args),
  // A chat's agents carry their faces for every member, so a teammate's Bot posts with its own.
  agentListChannelAgents: async (channelId: string, teamId: string) => {
    const requestedAt = Date.now()
    const listed = await window.api.agentListChannelAgents(channelId, teamId)

    receiveAgentAvatars(listed.agents, requestedAt)

    return listed
  },
  agentAddChannelAgent: (channelId: string, teamId: string, agentSessionId: string) =>
    window.api.agentAddChannelAgent(channelId, teamId, agentSessionId),
  agentRemoveChannelAgent: (channelId: string, teamId: string, agentSessionId: string) =>
    window.api.agentRemoveChannelAgent(channelId, teamId, agentSessionId),
  agentPostChannelMessage: (
    channelId: string,
    teamId: string,
    text: string,
    id: string,
    upload?: string,
    mentions?: string[],
    replyTo?: string,
  ) => window.api.agentPostChannelMessage(channelId, teamId, text, id, upload, mentions, replyTo),
}
