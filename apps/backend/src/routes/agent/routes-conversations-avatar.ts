import { z } from 'zod'

import { fullAccessFrom } from '@/lib/agent/auto-mode/start-mode'
import { BOT_AVATAR_BACKGROUNDS, FACE_NAME } from '@/lib/agent/bot-avatars'
import { faceUnavailable } from '@/lib/agent/bot-faces'
import { botInstructions } from '@/lib/agent/bot-instructions'
import {
  BOT_INSTRUCTIONS_LIMIT,
  BOT_PERSONAS,
  botPersonaFit,
  botPersonaState,
} from '@/lib/agent/bot-persona'
import { createBot } from '@/lib/agent/bots'
import { steerMembershipNotice } from '@/lib/agent/channel-membership-notice'
import { getReadableConversation, setConversationAvatar, updateBotSelf } from '@/lib/agent/db'
import { leaveChats, setBotPublic } from '@/lib/agent/db/bot-membership'
import { titleOf } from '@/lib/agent/title-schema'
import {
  validateRequestedAgentRuntime,
  validateRequestedRuntimeId,
} from '@/lib/claude-code-preview/runtime-routing'
import { AppError } from '@/lib/errors'
import { pruneAvatars, storeAvatar } from '@/lib/identity/avatar-upload'
import { isAgentCredential } from '@/lib/identity/cli-token-access'
import { avatarBodyLimit } from '@/routes/auth'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

const avatarBody = z
  .object({
    // A bot-avatar file name without `.svg`, e.g. `05-rembrandt`; null resets it.
    avatar: z.string().regex(FACE_NAME).nullable(),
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

  // A Bot keeps the face it already wears; only a new pick must be one the team can pick.
  if (avatar && avatar !== conversation.avatar && (await faceUnavailable(teamId, avatar)))
    throw new AppError(400, 'invalid_request', 'That avatar is not available')

  const byAgent = isAgentCredential(c.get('cliToken'))

  if (!(await setConversationAvatar(sessionId, avatar, userId, background, byAgent))) {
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
  const saved = await updateBotSelf(sessionId, userId, teamId, { instructions })

  if (!saved) throw new AppError(404, 'not_found', 'Bot not found')

  return c.json({ instructions: saved.instructions })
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
    title: titleOf(120).optional(),
    avatar: z.string().regex(FACE_NAME).optional(),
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
  if (await faceUnavailable(teamId, body.data.avatar))
    throw new AppError(400, 'invalid_request', 'That avatar is not available')

  // A Bot works on its own, so it starts in full access, as a new chat would set it.
  // That is its person's to give: one a task or agent token makes starts without.
  const principal = c.get('principal')

  // Making a Bot public shares it with the team: that is its person's to choose.
  if (body.data.public && !principal.person)
    throw new AppError(
      403,
      'cli_token_forbidden',
      'A bot or task cannot create a public Bot; its person can make it public.',
    )

  return c.json(
    await createBot(c.get('userId'), teamId, fullAccessFrom(principal), {
      source: { via: 'new_bot' },
      byAgent: !principal.person,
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
