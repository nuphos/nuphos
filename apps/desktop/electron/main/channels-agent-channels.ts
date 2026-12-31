import { BrowserWindow } from 'electron'

import * as agent from '../agent'

import type {
  BotImportSelection,
  BotImportSource,
  BotImportStart,
  BotImportTarget,
  StarterBotOptions,
} from '../../src/api/bot-import-types'
import type { EntityRef } from '../../src/api/entity-ref-types'
import type { IpcMainInvokeEvent } from 'electron'

// Channels: places where people and agents talk.
export const agentChannelChannels = {
  'agent:getBotImportStatus': (_e: unknown, target: BotImportTarget, id: string) =>
    agent.getBotImportStatus(target, id),
  'agent:previewStarterBot': (_e: unknown, target: BotImportTarget, options: StarterBotOptions) =>
    agent.previewStarterBot(target, options),
  'agent:chooseBotImport': (
    _e: unknown,
    target: BotImportStart,
    newCopy?: boolean | string,
    template?: { id: string; version: string },
  ) => agent.chooseBotImport(target, newCopy, template),
  'agent:listBotTemplates': () => agent.listBotTemplates(),
  'agent:applyBotImport': (
    _e: unknown,
    target: BotImportTarget,
    id: string,
    selection: BotImportSelection,
  ) => agent.applyBotImport(target, id, selection),
  'agent:saveBotExportSkill': (_e: unknown, source: BotImportSource) =>
    agent.saveBotExportSkill(source),
  'agent:createChannel': (_e: unknown, teamId: string, group?: boolean, title?: string) =>
    agent.createChannel(teamId, group, title),
  'agent:createBot': (_e: unknown, teamId: string, bot?: agent.NewBot) =>
    agent.createBot(teamId, bot),
  'agent:getTeamDirectory': (_e: unknown, teamId: string) => agent.getTeamDirectory(teamId),
  'agent:resolveEntityRefs': (_e: unknown, teamId: string, refs: EntityRef[]) =>
    agent.resolveEntityRefs(teamId, refs),
  'agent:setBotPublic': (_e: unknown, sessionId: string, teamId: string, isPublic: boolean) =>
    agent.setBotPublic(sessionId, teamId, isPublic),
  'agent:listBotPinnedBoards': (_e: unknown, botId: string, teamId: string) =>
    agent.listBotPinnedBoards(botId, teamId),
  'agent:setBotPinnedBoard': (
    _e: unknown,
    botId: string,
    teamId: string,
    boardId: string,
    pinned: boolean,
  ) => agent.setBotPinnedBoard(botId, teamId, boardId, pinned),
  'agent:listBotGuestChats': (_e: unknown, botId: string, teamId: string) =>
    agent.listBotGuestChats(botId, teamId),
  'agent:readBotGuestChat': (_e: unknown, botId: string, chatId: string, teamId: string) =>
    agent.readBotGuestChat(botId, chatId, teamId),
  'agent:startBotOnboarding': (_e: unknown, sessionId: string, teamId: string, channelId: string) =>
    agent.startBotOnboarding(sessionId, teamId, channelId),
  'agent:makeBot': (_e: unknown, sessionId: string, teamId: string) =>
    agent.makeBot(sessionId, teamId),
  'agent:listChannelMentions': (_e: unknown, teamId: string) => agent.listChannelMentions(teamId),
  'agent:notifyMention': (
    e: IpcMainInvokeEvent,
    args: {
      messageId: string
      byBot?: boolean
      title: string
      body: string
      sessionId: string
      teamId?: string
    },
  ) => agent.notifyMention({ ...args, parentWindow: BrowserWindow.fromWebContents(e.sender) }),
  'agent:notifyBotPost': (
    e: IpcMainInvokeEvent,
    args: { activitySeq: number; title: string; body: string; sessionId: string; teamId?: string },
  ) => agent.notifyBotPost({ ...args, parentWindow: BrowserWindow.fromWebContents(e.sender) }),
  'agent:listChannelAgents': (_e: unknown, channelId: string, teamId: string) =>
    agent.listChannelAgents(channelId, teamId),
  'agent:addChannelAgent': (_e: unknown, channelId: string, teamId: string, agentId: string) =>
    agent.addChannelAgent(channelId, teamId, agentId),
  'agent:removeChannelAgent': (_e: unknown, channelId: string, teamId: string, agentId: string) =>
    agent.removeChannelAgent(channelId, teamId, agentId),
  'agent:postChannelMessage': (
    _e: unknown,
    channelId: string,
    teamId: string,
    text: string,
    id: string,
    upload?: string,
    mentions?: string[],
    replyTo?: string,
  ) => agent.postChannelMessage(channelId, teamId, text, id, upload, mentions, replyTo),
}
