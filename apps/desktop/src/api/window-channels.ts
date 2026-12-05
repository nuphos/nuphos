import type { ChannelAgent, ChannelMention } from './agent-types.ts'
import type {
  BotImportPreview,
  BotImportSelection,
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
    target: BotImportTarget,
    newCopy: boolean | string,
    template: { id: string; version: string },
  ): Promise<BotImportPreview>
  /** The ZIP a person picks, or null when they cancel. */
  agentPickBotImport(): Promise<Uint8Array | null>
  agentPreviewBotImport(
    target: BotImportTarget,
    bytes: Uint8Array,
    newCopy: boolean,
  ): Promise<BotImportPreview>
  agentListBotTemplates(): Promise<BotTemplate[]>
  agentApplyBotImport(
    target: BotImportTarget,
    id: string,
    selection: BotImportSelection,
  ): Promise<BotImportPreview>
  agentSaveGrokExportSkill(): Promise<void>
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
    },
  ): Promise<{ sessionId: string; title: string; avatar: string; avatarBackground?: string }>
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
