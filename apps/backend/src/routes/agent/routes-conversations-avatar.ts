import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { unavailableBotAvatar } from '@/lib/agent/bot-avatar-availability'
import { BOT_AVATAR_BACKGROUNDS, BOT_AVATARS, derivedAvatar } from '@/lib/agent/bot-avatars'
import { BOT_INSTRUCTIONS_LIMIT, botInstructions } from '@/lib/agent/bot-instructions'
import { startBotOnboarding } from '@/lib/agent/bot-onboarding'
import { BOT_PERSONAS, botPersonaFit, botPersonaState } from '@/lib/agent/bot-persona'
import { createBot } from '@/lib/agent/bots'
import { steerMembershipNotice } from '@/lib/agent/channel-membership-notice'
import { startConversationTurn } from '@/lib/agent/conversation-turn'
import {
  claimBotAvatar,
  getReadableConversation,
  setConversationAvatar,
  updateBotSelf,
} from '@/lib/agent/db'
import { leaveChats, setBotPublic } from '@/lib/agent/db/bot-membership'
import { systemSender } from '@/lib/agent/message-metadata'
import {
  validateRequestedAgentRuntime,
  validateRequestedRuntimeId,
} from '@/lib/claude-code-preview/runtime-routing'
import { AppError } from '@/lib/errors'
import { pruneAvatars, storeAvatar } from '@/lib/identity/avatar-upload'
import { logError } from '@/lib/observability'
import { avatarBodyLimit } from '@/routes/auth'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

const avatarBody = z
  .object({
    // A bot-avatar file name without `.svg`, e.g. `05-rembrandt`; null resets it.
    avatar: z
      .string()
      .regex(/^\d{2}-[a-z0-9-]{1,40}$/)
      .nullable(),
    // The tint the face sits on; left out, the Bot keeps the one it has.
    background: z.enum(BOT_AVATAR_BACKGROUNDS).optional(),
    teamId: z.string().optional(),
  })
  .strict()

// The owner changes a Bot's face, or takes it away to make the Bot a Task, and
// every viewer sees that. It never makes a Task a Bot: that is POST .../bot.
agent.patch('/conversations/:sessionId/avatar', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const body = avatarBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success) throw new AppError(400, 'invalid_request', 'Unknown avatar')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.data.teamId))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation || conversation.userId !== userId)
    throw new AppError(404, 'not_found', 'Conversation not found')
  const { avatar, background } = body.data

  // What the Bot already wears stays: only a new pick must be available.
  const wearing = new Set([conversation.avatar, conversation.avatarBackground])
  const picks = [avatar, background].filter((name) => !wearing.has(name ?? undefined))

  if (unavailableBotAvatar(teamId, ...picks))
    throw new AppError(400, 'invalid_request', 'That avatar is not available')

  if (!(await setConversationAvatar(sessionId, avatar, userId, background))) {
    if (body.data.avatar !== null && !conversation.avatar)
      throw new AppError(400, 'invalid_request', 'Only a Bot has a face to change')
    throw new AppError(404, 'not_found', 'Conversation not found')
  }
  // A photo the Bot wore until now is no longer its face.
  if (conversation._id) await pruneAvatars(conversation._id.toHexString())
  // A Task is never in a chat.
  if (body.data.avatar === null) await leaveChats(sessionId, userId)

  return c.json({ avatar, ...(background ? { background } : {}) })
})

const instructionsBody = z
  .object({ instructions: botInstructions, teamId: z.string().optional() })
  .strict()

// The owner rewrites a Bot's standing instructions in Bot details, as the Bot does with
// `update_self`: the same field and limits. They are in the system prompt the Bot's
// runtime session reads when it opens.
agent.patch('/conversations/:sessionId/instructions', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const body = instructionsBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success)
    throw new AppError(400, 'invalid_request', 'Instructions must be at most 8000 characters')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.data.teamId))
  const { instructions } = body.data

  if (!(await updateBotSelf(sessionId, userId, teamId, { instructions })))
    throw new AppError(404, 'not_found', 'Bot not found')

  return c.json({ instructions })
})

const personaBody = z
  .object({
    instructions: botInstructions,
    persona: z.enum(BOT_PERSONAS).optional(),
    teamId: z.string().optional(),
  })
  .strict()

// Bot details asks which personality a Bot's instructions carry and, given `persona`, for
// the instructions with only that section switched. It saves nothing: the owner's Save does.
agent.post('/bot-persona', async (c) => {
  const body = personaBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success)
    throw new AppError(400, 'invalid_request', 'Instructions must be at most 8000 characters')
  await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.data.teamId))
  const { instructions, persona } = body.data

  // `overBy` is how many characters each personality would put past the limit; 0 fits.
  if (!persona) {
    const overBy = Object.fromEntries(
      BOT_PERSONAS.map((next) => [next, botPersonaFit(instructions, next).overBy]),
    )

    return c.json({ current: botPersonaState(instructions), overBy })
  }

  const { rewritten, length, overBy } = botPersonaFit(instructions, persona)

  if (overBy > 0)
    throw new AppError(
      400,
      'invalid_request',
      `The instructions are too long for this personality: ${length} characters, ${overBy} over the ${BOT_INSTRUCTIONS_LIMIT} limit`,
      { limit: BOT_INSTRUCTIONS_LIMIT, length, overBy },
    )

  return c.json({ current: persona, instructions: rewritten })
})

const visibilityBody = z.object({ public: z.boolean(), teamId: z.string().optional() }).strict()

// The owner makes a Bot public, so any teammate may find it and bring it into a chat, or private.
agent.patch('/conversations/:sessionId/visibility', async (c) => {
  const body = visibilityBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success) throw new AppError(400, 'invalid_request', 'public must be true or false')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.data.teamId))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const sessionId = c.req.param('sessionId')
  const left = await setBotPublic(sessionId, c.get('userId'), teamId, body.data.public)

  if (!left) throw new AppError(404, 'not_found', 'Bot not found')
  for (const chat of left) await steerMembershipNotice(sessionId, teamId, chat, false)

  return c.json({ public: body.data.public })
})

// The owner gives a Bot a photo for a face. Like the PATCH above, it never makes a Task a Bot.
agent.put('/conversations/:sessionId/avatar/image', avatarBodyLimit, async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation?._id || conversation.userId !== userId)
    throw new AppError(404, 'not_found', 'Conversation not found')
  if (!conversation.avatar)
    throw new AppError(400, 'invalid_request', 'Only a Bot has a face to change')
  const botId = conversation._id.toHexString()
  const avatar = await storeAvatar(botId, new Uint8Array(await c.req.arrayBuffer()))

  if (!(await setConversationAvatar(sessionId, avatar, userId)))
    throw new AppError(404, 'not_found', 'Conversation not found')
  await pruneAvatars(botId)

  return c.json({ avatar })
})

// "+" on Bots. It is placed on the runtime the client would start a new chat on, so its
// composer shows that runtime and its first turn runs there.
const createBotBody = z
  .object({
    teamId: z.string().optional(),
    onboarding: z.boolean().optional(),
    persona: z.enum(BOT_PERSONAS).optional(),
    starter: z.literal('coordinate').optional(),
    locale: z.string().min(2).max(35).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    avatar: z.enum(BOT_AVATARS).optional(),
    background: z.enum(BOT_AVATAR_BACKGROUNDS).optional(),
    runtimeId: z.unknown().optional(),
    agentRuntime: z.unknown().optional(),
    runtimeLabel: z.string().max(200).optional(),
    public: z.boolean().optional(),
  })
  .strict()

agent.post('/bots', async (c) => {
  const body = createBotBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success) throw new AppError(400, 'invalid_request', 'Invalid Bot request')
  const { runtimeId, agentRuntime, runtimeLabel } = body.data

  validateRequestedRuntimeId(runtimeId)
  validateRequestedAgentRuntime(agentRuntime)
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.data.teamId))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  if (unavailableBotAvatar(teamId, body.data.avatar, body.data.background))
    throw new AppError(400, 'invalid_request', 'That avatar is not available')

  // A Bot works on its own, so it starts in full access, as a new chat would set it.
  // That is its person's to give: one a task or agent token makes starts without.
  const fullAccess = !c.get('agentRun') && c.get('cliToken')?.kind !== 'agent'

  return c.json(
    await createBot(c.get('userId'), teamId, fullAccess, {
      source: { via: 'new_bot' },
      onboarding: body.data.onboarding,
      persona: body.data.persona,
      starter: body.data.starter,
      locale: body.data.locale,
      title: body.data.title,
      avatar: body.data.avatar,
      background: body.data.background,
      // Private unless its maker chose public: older clients never send it (#5683).
      public: body.data.public,
      agentRuntime,
      runtimeId,
      runtimeLabel,
    }),
    201,
  )
})

const MAKE_BOT_PROMPT =
  'This conversation is now a Bot: a persistent agent with its own name, face and standing instructions. ' +
  'From the conversation so far, choose a short name for yourself and write the instructions you should keep following, ' +
  'then save both with the `update_self` tool. Reply with one line saying who you are now.'

// "Make this a Bot": a top-level Task gets the face its id derives, so it is a Bot at
// once, and is asked to name and describe itself with `update_self`.
agent.post('/conversations/:sessionId/bot', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation || conversation.userId !== userId || conversation.kind === 'channel' || !teamId)
    throw new AppError(404, 'not_found', 'Conversation not found')
  if (conversation.avatar) return c.json({ avatar: conversation.avatar })
  // A sub-task stays its parent's: as a Bot it would show both there and in Bots.
  if (conversation.parentSessionId)
    throw new AppError(400, 'invalid_request', 'A sub-task cannot become a Bot')
  const avatar = derivedAvatar(sessionId)

  // A second click that lost the race finds the face set: nothing more to do.
  if (!(await claimBotAvatar(sessionId, avatar, userId))) {
    const current = await getReadableConversation(sessionId, userId, teamId)

    return c.json({ avatar: current?.avatar ?? avatar })
  }
  // Runs or queues as its own turn; the reply streams to whoever watches. Both
  // the hand-off and the turn itself report a failure here, not as unhandled.
  void startConversationTurn(
    {
      userId,
      teamId,
      targetSessionId: sessionId,
      messageId: randomUUID(),
      locale: conversation.metadata?.locale ?? 'en-US',
    },
    { ...conversation, avatar },
    MAKE_BOT_PROMPT,
    'agent.resource',
    systemSender('nuphos:make-bot', 'Nuphos'),
  )
    .then(({ run }) => run)
    .catch((error: unknown) => {
      logError('agent.make_bot.turn_failed', error)
    })

  return c.json({ avatar })
})

const onboardingBody = z.object({ channelId: z.string().uuid() }).strict()

agent.post('/conversations/:sessionId/bot-onboarding', async (c) => {
  const body = onboardingBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success) throw new AppError(400, 'invalid_request', 'Invalid Bot chat')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')

  return c.json(
    await startBotOnboarding(
      c.get('userId'),
      teamId,
      c.req.param('sessionId'),
      body.data.channelId,
    ),
  )
})
