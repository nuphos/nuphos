import { openConversation, sealText, sealTitle } from '../vault/conversation.ts'

import { callJson, teamQuery } from './http.ts'

import type { ChannelAgent, ChannelMention } from '../../src/api/agent-types'
import type {
  BotGuestChat,
  BotGuestMessage,
  BotPinnedBoard,
  TeamDirectoryMember,
} from '../../src/api/bot-directory-types'
import type { EntityRef, ResolvedEntityRef } from '../../src/api/entity-ref-types'
import type { FileTransferGroup } from '../../src/types'

const at = (sessionId: string) => `/agent/conversations/${encodeURIComponent(sessionId)}`

/**
 * A new channel, private until shared; its people and agents are added after.
 * Without a name, each member sees it called by the others in it.
 */
export async function createChannel(
  teamId: string,
  group?: boolean,
  title?: string,
): Promise<{ sessionId: string }> {
  return callJson('POST', `/agent/channels${teamQuery(teamId)}`, {
    ...(group ? { group } : {}),
    ...(title ? { title: await sealTitle(teamId, title) } : {}),
  })
}

/** Where a new Bot runs: the runtime a new chat would start on. */
export type NewBot = {
  onboarding?: boolean
  starter?: 'coordinate'
  locale?: string
  title?: string
  avatar?: string
  background?: string
  runtimeId?: string
  agentRuntime?: string
  runtimeLabel?: string
  /** Whether teammates may find the Bot and add it to their chats (#5683). */
  public?: boolean
  /** The voice the Bot starts with; left out, the Bot has no personality section. */
  persona?: 'gentle' | 'professional' | 'concise' | 'coach' | 'cheeky'
}

/** "+" on Bots: a Bot with a name and a face, before anyone types. */
export async function createBot(
  teamId: string,
  bot: NewBot = {},
): Promise<{ sessionId: string; title: string; avatar: string; avatarBackground?: string }> {
  return callJson('POST', `/agent/bots${teamQuery(teamId)}`, {
    ...bot,
    ...(bot.title ? { title: await sealTitle(teamId, bot.title) } : {}),
  })
}

/** "Make this a Bot": the Task gets its face and is asked to name itself. */
export async function makeBot(sessionId: string, teamId: string): Promise<{ avatar: string }> {
  return callJson('POST', `${at(sessionId)}/bot${teamQuery(teamId)}`, {})
}

export async function listChannelAgents(
  channelId: string,
  teamId: string,
): Promise<{ agents: ChannelAgent[] }> {
  return callJson('GET', `${at(channelId)}/agents${teamQuery(teamId)}`)
}

/** Only the agent's owner can add it: their word that the channel may talk to it. */
export async function addChannelAgent(
  channelId: string,
  teamId: string,
  agentSessionId: string,
): Promise<{ agents: ChannelAgent[] }> {
  return callJson('POST', `${at(channelId)}/agents${teamQuery(teamId)}`, {
    sessionId: agentSessionId,
  })
}

export async function removeChannelAgent(
  channelId: string,
  teamId: string,
  agentSessionId: string,
): Promise<void> {
  await callJson(
    'DELETE',
    `${at(channelId)}/agents/${encodeURIComponent(agentSessionId)}${teamQuery(teamId)}`,
  )
}

/**
 * `id` makes a resend the same message; `upload` is a finished upload's group;
 * `mentions` are the user ids of the composer's mention chips; `replyTo` is the
 * id of the post it answers. An encrypted team's text leaves sealed for the channel.
 */
export async function postChannelMessage(
  channelId: string,
  teamId: string,
  text: string,
  id: string,
  upload?: string,
  mentions?: string[],
  replyTo?: string,
): Promise<{ id: string }> {
  return callJson('POST', `${at(channelId)}/channel-messages${teamQuery(teamId)}`, {
    text: text && (await sealText(teamId, channelId, text)),
    id,
    ...(upload ? { upload } : {}),
    ...(mentions?.length ? { mentions } : {}),
    ...(replyTo ? { replyTo } : {}),
  })
}

/** A file posted in the channel, with fresh links, for anyone who can read it. */
export async function resolveChannelAttachment(
  channelId: string,
  teamId: string,
  groupId: string,
): Promise<FileTransferGroup> {
  return callJson(
    'GET',
    `${at(channelId)}/attachments/${encodeURIComponent(groupId)}${teamQuery(teamId)}`,
  )
}

/** The Inbox's channel entries: posts that @mention the viewer. */
export async function listChannelMentions(teamId: string): Promise<{ mentions: ChannelMention[] }> {
  const { mentions } = await callJson<{ mentions: ChannelMention[] }>(
    'GET',
    `/agent/channels/mentions${teamQuery(teamId)}`,
  )

  return {
    mentions: await Promise.all(
      mentions.map((mention) => openConversation(teamId, mention.channelId, mention)),
    ),
  }
}

export function startBotOnboarding(
  sessionId: string,
  teamId: string,
  channelId: string,
): Promise<{ started: boolean }> {
  return callJson('POST', `${at(sessionId)}/bot-onboarding${teamQuery(teamId)}`, {
    channelId,
  })
}

/** The team's people and the Bots the viewer may bring into a chat: their public ones and the viewer's own (#5683). */
export async function getTeamDirectory(
  teamId: string,
): Promise<{ members: TeamDirectoryMember[] }> {
  return callJson('GET', `/agent/team-directory${teamQuery(teamId)}`)
}

/** What the objects posts point to are now, for the viewer (#6602). */
export function resolveEntityRefs(
  teamId: string,
  refs: EntityRef[],
): Promise<{ refs: ResolvedEntityRef[] }> {
  return callJson('POST', `/teams/${encodeURIComponent(teamId)}/entity-refs/resolve`, { refs })
}

/** The owner makes a Bot public, or private again. */
export async function setBotPublic(
  sessionId: string,
  teamId: string,
  isPublic: boolean,
): Promise<{ public: boolean }> {
  return callJson('PATCH', `${at(sessionId)}/visibility`, { public: isPublic, teamId })
}

/** The Boards pinned to a Bot's details; anyone who can read the Bot sees them. */
export async function listBotPinnedBoards(
  botId: string,
  teamId: string,
): Promise<{ boards: BotPinnedBoard[] }> {
  return callJson('GET', `${at(botId)}/pinned-boards${teamQuery(teamId)}`)
}

/** The Bot's owner pins a Board to it, or unpins it; answers with the new list. */
export async function setBotPinnedBoard(
  botId: string,
  teamId: string,
  boardId: string,
  pinned: boolean,
): Promise<{ boards: BotPinnedBoard[] }> {
  return callJson(
    pinned ? 'PUT' : 'DELETE',
    `${at(botId)}/pinned-boards/${encodeURIComponent(boardId)}`,
    {
      teamId,
    },
  )
}

/** The chats teammates brought a Bot into without its owner, for the owner to read (#5683). */
export async function listBotGuestChats(
  botId: string,
  teamId: string,
): Promise<{ chats: BotGuestChat[] }> {
  return callJson('GET', `${at(botId)}/guest-chats${teamQuery(teamId)}`)
}

/** What the Bot saw of one of those chats; read-only. */
export async function readBotGuestChat(
  botId: string,
  chatId: string,
  teamId: string,
): Promise<{ messages: BotGuestMessage[] }> {
  const chat = await callJson<{ messages: BotGuestMessage[] }>(
    'GET',
    `${at(botId)}/guest-chats/${encodeURIComponent(chatId)}${teamQuery(teamId)}`,
  )

  return openConversation(teamId, chatId, chat)
}
