import { AppError } from '@/lib/errors'
import { pruneAvatars } from '@/lib/identity/avatar-upload'
import { cutTitle, isSealedName, isSealedTitle } from '@/lib/identity/encryption'
import { shownTitle } from '@/lib/secrets/shown-text'
import { teamCapabilities } from '@/lib/team-encryption'

import { BOT_INSTRUCTIONS_LIMIT, carryBotPersona } from '../bot-persona'

import { isBotChat } from './archive'
import { asOnlyMove, isValidParent } from './conversation-move'
import { keepsCredentialSource, moveNotAllowed } from './credential-source'
import { pushTimelineEvent } from './participants'
import { agentConversations, withTeamScope } from './shared'

import type { BotAvatarBackground } from '../bot-avatars'
import type { BotChangeSource, ConversationTimelineEvent } from './timeline-events'

/** The record of a face given, changed or (null) taken away: who did it and how. */
export function botChange(
  by: { actorId: string } & BotChangeSource,
  avatar: string | null,
): ConversationTimelineEvent {
  return { kind: 'bot_changed', at: new Date(), ...by, ...(avatar === null ? {} : { avatar }) }
}

// Written in the same update as the face, so one cannot exist without the other.
const botChanged = (...change: Parameters<typeof botChange>) =>
  pushTimelineEvent(botChange(...change))

// Refuses to blank a title. The conversation already carries a usable one from
// insert (`fallbackTitle`); overwriting it with '' leaves every reader falling
// back to the raw first message. An end-to-end encrypted team keeps no plaintext one.
export async function updateConversationTitle(
  sessionId: string,
  userId: string,
  teamId: string | undefined,
  title: string,
): Promise<boolean> {
  const next = title.trim()

  if (!next || (!isSealedTitle(next) && !(await teamCapabilities(teamId)).serverTitles))
    return false
  const result = await agentConversations().updateOne(
    { sessionId, userId, titleManuallySet: { $ne: true } },
    { $set: { title: await shownTitle(next) } },
  )

  return result.matchedCount > 0
}

async function assertSealed(teamId: string | undefined, sealed: boolean, what = 'Titles') {
  if (!sealed && !(await teamCapabilities(teamId)).serverTitles)
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      `${what} in an end-to-end encrypted team are encrypted on members' devices`,
    )
}

// A manual title wins over an already-running background title generator.
export async function renameConversation(
  sessionId: string,
  userId: string,
  teamId: string | undefined,
  title: string,
): Promise<boolean> {
  const next = title.trim()

  if (!next || cutTitle(next, 120) !== next) return false
  await assertSealed(teamId, isSealedTitle(next))
  const chat = await agentConversations().findOne(withTeamScope({ sessionId, userId }, teamId))
  // A Bot's chat is called by its Bot, so renaming the chat renames the Bot.
  const target = (chat && isBotChat(chat) && chat.agentSessionIds?.[0]) || sessionId
  const result = await agentConversations().updateOne(
    { ...withTeamScope({ sessionId: target, userId }, teamId), external: { $exists: false } },
    { $set: { title: cutTitle(await shownTitle(next), 120), titleManuallySet: true } },
  )

  return result.matchedCount > 0
}

// A Bot's new face, and the tint it sits on when given (`none` clears it); null
// takes the face away, so the Bot is a Task again. Only a Bot has a face to
// change: a Task becomes one through claimBotAvatar. Clients own the catalog
// and ignore a name they do not know. An agent takes a face away only from a Bot
// that is not nested: any other would start to use what is above it.
export async function setConversationAvatar(
  sessionId: string,
  avatar: string | null,
  actorId: string,
  background?: BotAvatarBackground,
  byAgent = false,
): Promise<boolean> {
  const $push = botChanged({ actorId, via: 'avatar_route' }, avatar)
  const result = await agentConversations().updateOne(
    avatar === null
      ? { sessionId, ...(byAgent && { parentSessionId: { $exists: false } }) }
      : { sessionId, avatar: { $exists: true } },
    avatar === null
      ? { $unset: { avatar: '', avatarBackground: '' }, $push }
      : background === 'none'
        ? { $set: { avatar }, $unset: { avatarBackground: '' }, $push }
        : { $set: { avatar, ...(background ? { avatarBackground: background } : {}) }, $push },
  )

  if (byAgent && avatar === null && result.matchedCount === 0) throw moveNotAllowed()

  return result.matchedCount > 0
}

// "Make this a Bot": the face is set only while there is none and it is not nested, so of two
// requests racing, exactly one wins and the other sees it already done.
export async function claimBotAvatar(
  sessionId: string,
  avatar: string,
  actorId: string,
): Promise<boolean> {
  const result = await agentConversations().updateOne(
    { sessionId, avatar: { $exists: false }, parentSessionId: { $exists: false } },
    // `botGreeting`: its first chat opens with a word from it, not blank (`greetFromTask`).
    {
      $set: { avatar, botGreeting: 'pending' },
      $push: botChanged({ actorId, via: 'make_bot' }, avatar),
    },
  )

  return result.modifiedCount > 0
}

export type BotSelfUpdate = {
  title?: string
  avatar?: string
  instructions?: string
  botOnboarding?: 'completed'
}

// A Bot (a conversation with an avatar) edits its own name, face and
// instructions. A Task has no avatar, so this never turns a Task into a Bot.
// Returns what was stored, or false when there is no such Bot to write.
export async function updateBotSelf(
  sessionId: string,
  userId: string,
  teamId: string | undefined,
  requested: BotSelfUpdate,
  via: 'update_self' | 'bot_import' = 'update_self',
): Promise<BotSelfUpdate | false> {
  let update = requested

  if (update.botOnboarding && !update.instructions?.trim()) return false
  if (update.title !== undefined) await assertSealed(teamId, isSealedTitle(update.title))
  if (update.instructions && !isSealedName(update.instructions)) {
    await assertSealed(teamId, false, "A Bot's instructions")
    // The Bot's own rewrite must not drop the personality its owner picked (#7038).
    const current = await agentConversations().findOne(
      withTeamScope({ sessionId, userId, avatar: { $exists: true } }, teamId),
      { projection: { instructions: 1 } },
    )

    const instructions = carryBotPersona(current?.instructions, update.instructions)
    const { length } = instructions
    const overBy = length - BOT_INSTRUCTIONS_LIMIT

    // Callers check the text they got; the kept section can push the stored one past the limit.
    if (overBy > 0)
      throw new AppError(
        400,
        'invalid_request',
        `The instructions are too long with the personality section kept: ${length} characters, ${overBy} over the ${BOT_INSTRUCTIONS_LIMIT} limit`,
        { limit: BOT_INSTRUCTIONS_LIMIT, length, overBy },
      )
    update = { ...update, instructions }
  }
  const bot = await agentConversations().findOneAndUpdate(
    withTeamScope(
      {
        sessionId,
        userId,
        avatar: { $exists: true },
        ...(update.botOnboarding
          ? {
              botOnboarding: 'active',
              inputRequests: { $not: { $elemMatch: { status: 'open', category: 'preference' } } },
            }
          : {}),
      },
      teamId,
    ),
    {
      $set: {
        ...update,
        ...(update.title === undefined
          ? {}
          : { title: await shownTitle(update.title), titleManuallySet: true }),
      },
      ...(update.avatar === undefined
        ? {}
        : { $push: botChanged({ actorId: userId, via }, update.avatar) }),
    },
    { projection: { _id: 1 } },
  )

  // A photo the Bot wore until now is no longer its face.
  if (bot && update.avatar !== undefined) await pruneAvatars(bot._id.toHexString())

  return bot !== null && update
}

// Nests a conversation under another one, or stops nesting it when `parentSessionId`
// is null. An `agent`, the conversation that asks when there is one, may not change whose
// credentials and mode the conversation uses, except to its own.
export async function setConversationParent(
  sessionId: string,
  userId: string,
  teamId: string | undefined,
  parentSessionId: string | null,
  agent?: { sessionId?: string },
): Promise<'ok' | 'not_found' | 'invalid_parent'> {
  const filter = {
    ...withTeamScope({ sessionId, userId }, teamId),
    external: { $exists: false },
  }

  return asOnlyMove(userId, async (session) => {
    const projection = { sessionId: 1, userId: 1, teamId: 1, parentSessionId: 1 }
    const found = await agentConversations().findOne(filter, { projection, session })

    if (!found) return 'not_found'
    if (parentSessionId !== null && !(await isValidParent(found, parentSessionId, session)))
      return 'invalid_parent'
    if (agent && !(await keepsCredentialSource(found, parentSessionId, agent.sessionId, session)))
      throw moveNotAllowed()
    await agentConversations().updateOne(
      filter,
      parentSessionId === null
        ? { $unset: { parentSessionId: '' } }
        : { $set: { parentSessionId } },
      { session },
    )

    return 'ok'
  })
}

export async function getCompactionSummary(
  sessionId: string,
  userId: string,
): Promise<{ summary: string; messageCount: number } | null> {
  const doc = await agentConversations().findOne(
    { sessionId, userId },
    { projection: { compactionSummary: 1, compactionMessageCount: 1 } },
  )

  if (!doc?.compactionSummary || doc.compactionMessageCount == null) return null

  return { summary: doc.compactionSummary, messageCount: doc.compactionMessageCount }
}

export async function updateCompactionSummary(
  sessionId: string,
  userId: string,
  summary: string,
  messageCount: number,
): Promise<void> {
  await agentConversations().updateOne(
    {
      sessionId,
      userId,
      $or: [
        { compactionMessageCount: { $lt: messageCount } },
        { compactionMessageCount: { $exists: false } },
      ],
    },
    { $set: { compactionSummary: summary, compactionMessageCount: messageCount } },
  )
}
