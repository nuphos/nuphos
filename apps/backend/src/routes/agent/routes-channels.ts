import { randomUUID } from 'node:crypto'

import { Hono } from 'hono'

import {
  agentConversations,
  getConversationBySessionId,
  getReadableConversation,
  upsertConversationShell,
} from '@/lib/agent/db'
import { isBotChat } from '@/lib/agent/db/archive'
import { mayAddChannelAgent } from '@/lib/agent/db/bot-guests'
import { listChannelAgents } from '@/lib/agent/db/channel-agents'
import {
  addChannelAgent,
  isChannel,
  listChannelMentions,
  ownsChannelAgent,
  removeChannelAgent,
} from '@/lib/agent/db/channels'
import { addConversationParticipants } from '@/lib/agent/db/participants'
import { channelUploadPart, resolveChannelFiles } from '@/lib/agent/channel-attachments'
import { greetFromTask } from '@/lib/agent/bot-onboarding'
import { captureHumanInteraction } from '@/lib/agent/human-interaction'
import { withPresence } from '@/lib/agent/channel-agent-presence'
import { channelFacesField } from '@/lib/agent/channel-faces'
import { postChannelMessage } from '@/lib/agent/channel-chat'
import { steerMembershipNotice } from '@/lib/agent/channel-membership-notice'
import { replyQuote } from '@/lib/agent/channel-reply'
import { resolveMentions } from '@/lib/agent/mentions'
import { createMessageMetadata } from '@/lib/agent/message-attribution'
import { teamDirectory } from '@/lib/agent/team-directory'
import { AppError } from '@/lib/errors'
import { isSealedTitle } from '@/lib/identity/encryption'
import { createRouter } from '@/routes/registry/router'

import { assertSealedPost } from './channel-post-sealed'
import { buildConversationOwnerMap } from './conversation-view'
import { postAsBot, readAsBot } from './routes-channels-bot'
import {
  assertConversationSendable,
  readTeamIdCandidate,
  resolveVerifiedTeamId,
} from './team-scope'

import type { AgentConversation } from '@/lib/agent/db'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

// A channel is a conversation that runs no agent: a channel where people and
// agents talk. Its people are the conversation's participants, managed by the
// participants routes; this router adds the agents and the messages.
export const channelRoutes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())

const MAX_TITLE_LENGTH = 200
// A chat message, not a document.
const MAX_MESSAGE_LENGTH = 20_000

type Body = Record<string, unknown>

async function readBody(c: Context): Promise<Body> {
  return (await c.req.json().catch(() => ({}))) as Body
}

async function requireTeam(c: Context<{ Variables: AuthVariables }>, body: Body = {}) {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')

  return teamId
}

function requireText(value: unknown, name: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : ''

  if (!text || text.length > max)
    throw new AppError(400, 'invalid_request', `${name} must be 1 to ${String(max)} characters`)

  return text
}

function channelOrNotFound(conversation: AgentConversation | null): AgentConversation {
  if (!conversation || !isChannel(conversation))
    throw new AppError(404, 'not_found', 'Channel not found')

  return conversation
}

async function agentsResponse(
  c: Context<{ Variables: AuthVariables }>,
  channel: AgentConversation | null,
) {
  const found = channelOrNotFound(channel)
  const viewer = { id: c.get('userId'), acceptLanguage: c.req.header('accept-language') }

  return { agents: await withPresence(found, await listChannelAgents(found), viewer) }
}

channelRoutes.handle('agent.channels.create', async (c) => {
  const body = await readBody(c)
  const teamId = await requireTeam(c, body)
  // A chat may go unnamed: each member then sees it called by the others in it.
  const title = typeof body.title === 'string' ? body.title.trim() : ''

  if (title.length > MAX_TITLE_LENGTH && !isSealedTitle(title))
    throw new AppError(
      400,
      'invalid_request',
      `title must be at most ${String(MAX_TITLE_LENGTH)} characters`,
    )
  const sessionId = randomUUID()

  await upsertConversationShell({
    sessionId,
    userId: c.get('userId'),
    teamId,
    title,
    firstMessage: '',
    kind: 'channel',
  })
  // A named chat is a group, even with just its owner and one Bot in it.
  if (body.group === true || title)
    await agentConversations().updateOne({ sessionId }, { $set: { group: true } })

  return c.json({ sessionId }, 201)
})

// Teammates and the Bots a chat can bring in: their public ones and all of the viewer's (#5683).
channelRoutes.handle('agent.teamDirectory.list', async (c) => {
  const teamId = await requireTeam(c)

  return c.json({ members: await teamDirectory(teamId, c.get('userId'), c.req.query('q') ?? '') })
})

// The Inbox's channel entries: posts that @mention the viewer, until they reply there.
channelRoutes.handle('agent.channels.mentions.list', async (c) => {
  const teamId = await requireTeam(c)
  const viewerId = c.get('userId')
  const mentions = await listChannelMentions(teamId, viewerId)
  const unnamed = mentions.filter((mention) => mention.kind === 'channel' && !mention.title)

  if (unnamed.length === 0) return c.json({ mentions })
  // An unnamed chat is called by everyone but the viewer, as in the chat list.
  const people = await buildConversationOwnerMap(teamId, [])
  const titles = new Map(
    await Promise.all(
      unnamed.map(async (mention) => {
        const channel = await getConversationBySessionId(mention.channelId)
        const named = channel ? await channelFacesField(channel, viewerId, people) : {}

        return [mention.channelId, named.title ?? ''] as const
      }),
    ),
  )

  return c.json({
    mentions: mentions.map((mention) => ({
      ...mention,
      title: titles.get(mention.channelId) ?? mention.title,
    })),
  })
})

channelRoutes.handle('agent.conversations.agents.list', async (c) => {
  const teamId = await requireTeam(c)
  const channel = await getReadableConversation(c.req.param('sessionId'), c.get('userId'), teamId)

  return c.json(await agentsResponse(c, channel))
})

// Adding an agent is its owner's word that everyone here may talk to it, so only its
// owner can, or anyone when its owner made it public. Approvals stay with the owner.
channelRoutes.handle('agent.conversations.agents.create', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  const teamId = await requireTeam(c, body)
  const channelId = c.req.param('sessionId')

  const found = channelOrNotFound(await assertConversationSendable(channelId, userId, teamId))
  const agentSessionId = body.sessionId

  if (typeof agentSessionId !== 'string' || !agentSessionId)
    throw new AppError(400, 'invalid_request', 'sessionId must name the agent’s conversation')
  if (!(await mayAddChannelAgent(agentSessionId, userId, teamId)))
    throw new AppError(403, 'forbidden', 'Only its owner can add this private Bot')

  const joins = !found.agentSessionIds?.includes(agentSessionId)

  // A Bot's 1:1 chat stays 1:1, matching `isShareable` on participants (#7239).
  if (joins && isBotChat(found))
    throw new AppError(403, 'not_shareable', 'A 1-on-1 Bot chat cannot add another Bot')
  const channel = await addChannelAgent(channelId, agentSessionId, userId)

  await greetFromTask(userId, teamId, agentSessionId, channel)
  if (channel && joins) await steerMembershipNotice(agentSessionId, teamId, channel, true)

  return c.json(await agentsResponse(c, channel))
})

// Either side may end it: the channel's owner, or the agent's owner, even when
// they cannot read the channel it was brought into.
channelRoutes.handle('agent.conversations.agents.delete', async (c) => {
  const userId = c.get('userId')
  const teamId = await requireTeam(c)
  const channelId = c.req.param('sessionId')
  const agentSessionId = c.req.param('agentSessionId')
  const found = await getConversationBySessionId(channelId)
  const channel = channelOrNotFound(found?.teamId === teamId ? found : null)

  if (channel.userId !== userId && !(await ownsChannelAgent(agentSessionId, userId, teamId)))
    throw new AppError(
      403,
      'forbidden',
      'Only the channel owner or the agent’s owner can remove it',
    )

  const leaves = channel.agentSessionIds?.includes(agentSessionId)

  await removeChannelAgent(channelId, agentSessionId)
  if (leaves) await steerMembershipNotice(agentSessionId, teamId, channel, false)

  // Nothing back: the agent's owner may not be allowed to see who else is here.
  return c.body(null, 204)
})

// A file posted here, for anyone who can read the chat.
channelRoutes.handle('agent.conversations.attachments.get', async (c) => {
  const teamId = await requireTeam(c)
  const channel = channelOrNotFound(
    await getReadableConversation(c.req.param('sessionId'), c.get('userId'), teamId),
  )

  return c.json(await resolveChannelFiles(channel, c.req.param('groupId')))
})

// A Bot token's read of a channel its Bot is in (`routes-channels-bot`).
channelRoutes.handle('agent.conversations.channelMessages.list', async (c) => {
  const botSessionId = c.get('cliToken')?.botSessionId

  if (!botSessionId) throw new AppError(403, 'forbidden', 'Only a Bot token reads a channel here')

  return c.json(await readAsBot(c, botSessionId))
})

// Records the message and wakes the channel's agents; each decides whether to answer.
channelRoutes.handle('agent.conversations.channelMessages.create', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  const token = c.get('cliToken')

  // A Bot token posts as its Bot, the way the Bot's own channel_post does.
  if (token?.botSessionId) {
    const text = requireText(body.text, 'text', MAX_MESSAGE_LENGTH)
    const replyTo = typeof body.replyTo === 'number' ? body.replyTo : undefined

    return c.json(await postAsBot(c, token.botSessionId, text, replyTo), 201)
  }
  const teamId = await assertSealedPost(await requireTeam(c, body), body)
  const channel = channelOrNotFound(
    await assertConversationSendable(c.req.param('sessionId'), userId, teamId),
  )
  // A file may go without words, as in any chat.
  const upload =
    typeof body.upload === 'string' && body.upload
      ? await channelUploadPart(teamId, userId, body.upload)
      : undefined
  const text =
    upload && !(typeof body.text === 'string' && body.text.trim())
      ? ''
      : requireText(body.text, 'text', MAX_MESSAGE_LENGTH)
  // A client id makes a resend the same message; the transcript skips ids it has.
  const id = typeof body.id === 'string' && body.id.length <= 100 ? body.id : randomUUID()
  const [metadata, mentions] = await Promise.all([
    createMessageMetadata(
      userId,
      'nuphos',
      c.req.header('X-Nuphos-Device-Id')?.trim() || undefined,
      token,
    ),
    resolveMentions(teamId, body.mentions, userId),
  ])

  if (mentions.length > 0) metadata.mentions = mentions
  // A reply quotes what it answers, as the server read it; an unknown id is no reply.
  const replyTo = await replyQuote(channel, body.replyTo)

  if (replyTo) metadata.replyTo = replyTo
  const posted = await postChannelMessage(channel, {
    id,
    text,
    metadata,
    files: upload ? [upload] : [],
  })

  // Speaking in a channel is joining it, as it is anywhere else.
  if (userId !== channel.userId) await addConversationParticipants(channel.sessionId, [userId])
  // A resent id is the same message, counted once.
  if (posted) captureHumanInteraction(c, 'channel', teamId, channel.group ? 'group' : 'bot_chat')

  return c.json({ id }, 201)
})
