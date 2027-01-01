// What an answer to a question card leaves in the channel it was asked in.
import { randomUUID } from 'node:crypto'

import { sealedFor } from '@/lib/identity/encryption'

import {
  agentConversations,
  appendConversationMessages,
  bumpConversationActivity,
  getConversationBySessionId,
} from './db'
import { conversationParticipantIds } from './db/participants'
import { botAncestorId } from './db/read-state'

import type { AgentConversation } from './db'
import type { InputRequest } from './db/pending-decision'
import type { MessageMetadata } from './message-metadata'

/** What a person picked or typed: for one question, or per question of a card that asks several. */
export type DecisionAnswer = {
  choices?: string[]
  text?: string
  questions?: { choices?: string[]; text?: string }[]
  /** Given in the Inbox, not on the card where it was asked. */
  answeredIn?: 'inbox'
}

/**
 * The owner's one open 1:1 chat with this Bot, the only channel its questions are asked and
 * answered in: a private channel whose only members are the two.
 */
export async function ownerBotChat(botId: string, owner: string): Promise<string | undefined> {
  const chats = (
    await agentConversations()
      .find(
        {
          userId: owner,
          kind: 'channel',
          agentSessionIds: [botId],
          generalAccess: 'none',
          external: { $exists: false },
          archivedAt: { $exists: false },
        },
        { projection: { sessionId: 1, userId: 1, participantIds: 1 } },
      )
      .toArray()
  ).filter((chat) => conversationParticipantIds(chat).length === 1)

  return chats.length === 1 ? chats[0]!.sessionId : undefined
}

/**
 * The chat an answer is recorded in: the owner's with the Bot that asked, or with the
 * Bot a Task asked under, where its card is shown too.
 */
export async function answerChat(asker: AgentConversation): Promise<string | undefined> {
  const bot = (await botAncestorId(asker.sessionId, asker)) ?? asker.sessionId

  return ownerBotChat(bot, asker.userId)
}

/**
 * The Bot whose open questions this chat shows its viewer: set only on the chat `ownerBotChat`
 * asks them in, named or not, so every client shows a card where its push opens.
 */
export async function questionsBotField(
  chat: Pick<AgentConversation, 'sessionId' | 'kind' | 'userId' | 'agentSessionIds'>,
  viewerId: string,
): Promise<{ questionsBotId?: string }> {
  const bot = chat.agentSessionIds?.length === 1 ? chat.agentSessionIds[0] : undefined

  if (chat.kind !== 'channel' || chat.userId !== viewerId || !bot) return {}
  const owner = (await getConversationBySessionId(bot))?.userId

  return owner === viewerId && (await ownerBotChat(bot, owner)) === chat.sessionId
    ? { questionsBotId: bot }
    : {}
}

/** The person answering, as their posts name them. */
export type Actor = {
  id: string
  displayName: string
  avatarURL?: string
  /**
   * How the answer arrived, unless typed in an app: a Bot token's sender is not the member, and
   * the token or client keeps the post from counting as their activity.
   */
  sent?: Partial<Pick<MessageMetadata, 'sender' | 'cliTokenId' | 'via'>>
}

function said({ choices, text }: { choices?: string[]; text?: string }): string {
  return text?.trim() || choices?.join(', ') || '(no answer)'
}

/** Each question the card asked, with what was said to it. */
export function answered(request: InputRequest, answer: DecisionAnswer) {
  const questions = request.questions ?? []

  if (!questions.length) return [{ question: request.question, said: said(answer) }]

  return questions.map((question, index) => ({
    question: question.question,
    said: said(answer.questions?.[index] ?? {}),
  }))
}

/**
 * The answer in the owner's chat with the Bot: the person's reply to
 * each question, as their own post. Written here, not posted, so it wakes no
 * one: the agent that asked already has it. Sealed words stay sealed for the asker.
 */
export async function recordInChannel(
  channelId: string,
  asker: AgentConversation,
  request: InputRequest,
  answer: DecisionAnswer,
  actor: Actor,
) {
  const channel = await getConversationBySessionId(channelId)

  if (!channel?.teamId) return
  const sentAt = new Date().toISOString()
  // Kept with the replies so the question's bubble outlives the card. Only the owner's
  // private chat with the Bot is ever written here.
  const askedCard = { question: request.question, at: new Date(request.askedAt).toISOString() }
  const sender = actor.sent?.sender ?? {
    type: 'user' as const,
    id: actor.id,
    displayName: actor.displayName,
    ...(actor.avatarURL ? { avatarURL: actor.avatarURL } : {}),
  }

  await appendConversationMessages({
    sessionId: channel.sessionId,
    userId: channel.userId,
    teamId: channel.teamId,
    messages: answered(request, answer).map((entry) => ({
      id: randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text: sealedFor(asker.sessionId, entry.said) }],
      metadata: {
        version: 1,
        sender,
        source: 'nuphos',
        sentAt,
        ...(actor.sent?.cliTokenId ? { cliTokenId: actor.sent.cliTokenId } : {}),
        ...(actor.sent?.via ? { via: actor.sent.via } : {}),
        replyTo: { authorName: asker.title || 'Nuphos agent', text: entry.question },
        requestId: request.id,
        askedCard,
        // Asked elsewhere (a Task, or the Bot from another channel): no reply is owed here.
        ...(request.channelId === channelId ? {} : { askedBy: asker.sessionId }),
        ...(answer.answeredIn ? { answeredIn: answer.answeredIn } : {}),
      } satisfies MessageMetadata,
    })),
  })
  await bumpConversationActivity(channel.sessionId, channel.userId)
}
