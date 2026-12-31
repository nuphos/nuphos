import type { ChannelAgent, ChannelMention } from './agent-types.ts'
import type {
  BotGuestChat,
  BotGuestMessage,
  BotPinnedBoard,
  TeamDirectoryMember,
} from './bot-directory-types.ts'
import type { EntityRef, ResolvedEntityRef } from './entity-ref-types.ts'
import type {
  BotImportPreview,
  BotImportSelection,
  BotImportSource,
  BotImportStart,
  BotImportTarget,
  BotTemplate,
  StarterBotOptions,
} from './bot-import-types'

/** Channels: places where people and agents talk. */
export type WindowChannelsApi = {
  agentGetBotImportStatus(target: BotImportTarget, id: string): Promise<BotImportPreview>
  agentPreviewStarterBot(
    target: BotImportTarget,
    options: StarterBotOptions,
  ): Promise<BotImportPreview>
  agentChooseBotImport(
    target: BotImportStart,
    newCopy?: boolean | string,
    template?: { id: string; version: string },
  ): Promise<BotImportPreview | null>
  agentListBotTemplates(): Promise<BotTemplate[]>
  agentApplyBotImport(
    target: BotImportTarget,
    id: string,
    selection: BotImportSelection,
  ): Promise<BotImportPreview>
  agentSaveBotExportSkill(source: BotImportSource): Promise<void>
  agentCreateChannel(
    teamId: string,
    group?: boolean,
    title?: string,
  ): Promise<{ sessionId: string }>
  agentCreateBot(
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
  ): Promise<{ sessionId: string; title: string; avatar: string; avatarBackground?: string }>
  agentGetTeamDirectory(teamId: string): Promise<{ members: TeamDirectoryMember[] }>
  agentResolveEntityRefs(teamId: string, refs: EntityRef[]): Promise<{ refs: ResolvedEntityRef[] }>
  agentSetBotPublic(
    sessionId: string,
    teamId: string,
    isPublic: boolean,
  ): Promise<{ public: boolean }>
  agentListBotPinnedBoards(botId: string, teamId: string): Promise<{ boards: BotPinnedBoard[] }>
  agentSetBotPinnedBoard(
    botId: string,
    teamId: string,
    boardId: string,
    pinned: boolean,
  ): Promise<{ boards: BotPinnedBoard[] }>
  agentListBotGuestChats(botId: string, teamId: string): Promise<{ chats: BotGuestChat[] }>
  agentReadBotGuestChat(
    botId: string,
    chatId: string,
    teamId: string,
  ): Promise<{ messages: BotGuestMessage[] }>
  agentStartBotOnboarding(
    sessionId: string,
    teamId: string,
    channelId: string,
  ): Promise<{ started: boolean }>
  /** Resolves once that turn ends; read-only, and stopping the wait never stops the turn. */
  agentWaitForRunEnd(args: { sessionId: string; teamId: string; streamId: string }): Promise<void>
  agentStopWaitingForRunEnd(streamId: string): Promise<void>
  agentMakeBot(sessionId: string, teamId: string): Promise<{ avatar: string }>
  agentListChannelMentions(teamId: string): Promise<{ mentions: ChannelMention[] }>
  agentListChannelAgents(channelId: string, teamId: string): Promise<{ agents: ChannelAgent[] }>
  agentAddChannelAgent(
    channelId: string,
    teamId: string,
    agentSessionId: string,
  ): Promise<{ agents: ChannelAgent[] }>
  agentRemoveChannelAgent(channelId: string, teamId: string, agentSessionId: string): Promise<void>
  agentNotifyMention(args: {
    messageId: string
    byBot?: boolean
    title: string
    body: string
    sessionId: string
    teamId?: string
  }): Promise<void>
  agentNotifyBotPost(args: {
    activitySeq: number
    title: string
    body: string
    sessionId: string
    teamId?: string
  }): Promise<void>
  agentPostChannelMessage(
    channelId: string,
    teamId: string,
    text: string,
    id: string,
    upload?: string,
    mentions?: string[],
    replyTo?: string,
  ): Promise<{ id: string }>
}
