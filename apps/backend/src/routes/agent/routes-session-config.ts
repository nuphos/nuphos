import { Hono } from 'hono'

import { getReadableConversation } from '@/lib/agent/db'
import { wakeWhereReplyFailed } from '@/lib/agent/deliver-waiting-answers'
import { conversationSettingsHistoryResponseSchema } from '@/lib/api/conversation-settings'
import { conversationSessionConfig } from '@/lib/claude-code-preview/session-config'
import { AppError } from '@/lib/errors'
import { requestClient } from '@/lib/request-origin'
import { createRouter } from '@/routes/registry/router'

import { buildConversationOwnerMap } from './conversation-view'
import { serializeSettingsHistory, settingsAgents, settingsUserIds } from './settings-history-view'
import {
  assertConversationWritable,
  readTeamIdCandidate,
  resolveVerifiedTeamId,
} from './team-scope'

import type { AuthVariables } from '@/middleware/auth'

export const sessionConfigRoutes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())

sessionConfigRoutes.handle('agent.conversations.modelConfig.list', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const conversation = await getReadableConversation(
    c.req.param('sessionId'),
    c.get('userId'),
    teamId,
  )

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')

  return c.json(await conversationSessionConfig(conversation, undefined, c.get('userId')))
})

sessionConfigRoutes.handle('agent.conversations.modelConfig.update', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const conversation = await assertConversationWritable(
    c.req.param('sessionId'),
    c.get('userId'),
    teamId,
  )

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  const body: unknown = await c.req.json()

  if (
    !body ||
    typeof body !== 'object' ||
    !('configId' in body) ||
    !('value' in body) ||
    typeof body.configId !== 'string' ||
    typeof body.value !== 'string' ||
    body.configId.length > 200 ||
    body.value.length > 500
  ) {
    throw new AppError(400, 'invalid_request', 'configId and value must be strings')
  }

  // Runtime admission orders configuration writes against prompts. A request
  // still preparing its context has not entered the runtime; a setting applied
  // then is valid for that next prompt. Redis stream ownership is not execution
  // state and may outlive runtime completion, so it cannot veto this action.
  const state = await conversationSessionConfig(
    conversation,
    { configId: body.configId, value: body.value },
    c.get('userId'),
    {
      actorId: c.get('userId'),
      via: 'picker',
      client: requestClient((name) => c.req.header(name)),
    },
  )

  // Another model may take what this one refused, as too long for it: chats still without a
  // reply are tried again now.
  if (body.configId === 'model') void wakeWhereReplyFailed(conversation.sessionId)

  return c.json(state)
})

sessionConfigRoutes.handle('agent.conversationSettingsHistory.list', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')
  const conversation = await getReadableConversation(
    c.req.param('sessionId'),
    c.get('userId'),
    teamId,
  )

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  const legacyActors = (conversation.timelineEvents ?? []).flatMap((event) =>
    event.kind === 'runtime_moved' ? [event.actorId] : [],
  )
  const lookup = {
    owners: await buildConversationOwnerMap(teamId, [
      ...settingsUserIds(conversation.settingsHistory),
      ...legacyActors,
    ]),
    agents: await settingsAgents(conversation.settingsHistory),
  }

  return c.json(
    conversationSettingsHistoryResponseSchema.parse({
      changes: serializeSettingsHistory(conversation, lookup),
    }),
  )
})
