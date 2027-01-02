import { z } from 'zod'

import { cleanUpArchived, stopArchivedTurns } from '@/lib/agent/archive-cleanup'
import { fullAccessFrom } from '@/lib/agent/auto-mode/start-mode'
import { startMode } from '@/lib/agent/auto-mode/store'
import { addedCredentialIds, answerCredentialAsks } from '@/lib/agent/credential-asks'
import {
  archiveConversationAs,
  credentialSource,
  getConversationBySessionId,
  getReadableConversation,
  recordAgentEvent,
  setConversationParent,
  setMessageFeedback,
  syncConversationTranscript,
  updateConversationCredentialAccess,
} from '@/lib/agent/db'
import { requireRuntimeInstance } from '@/lib/claude-code-preview/runtime-catalog'
import {
  isServerAuthoritativeTranscript,
  validateRequestedAgentRuntime,
  validateRequestedRuntimeId,
} from '@/lib/claude-code-preview/runtime-routing'
import { AppError } from '@/lib/errors'
import { isAgentCredential } from '@/lib/identity/cli-token-access'
import { cutTitle } from '@/lib/identity/encryption'
import { shownTitle } from '@/lib/secrets/shown-text'
import { assertTranscriptSealed } from '@/lib/team-encryption'

import { isTranscriptSyncBlockedBySlackBinding } from './chat-slack-bound'
import { hydrateStoredPrefix } from './chat-validate'
import { credentialAccessResponse } from './credential-access'
import { requestedCredentialAccess } from './credential-requested'
import { resolveAgentCredentialAccess } from './credential-resolve'
import { agent } from './router'
import {
  assertConversationWritable,
  readTeamIdCandidate,
  resolveVerifiedTeamId,
} from './team-scope'
import { getFirstTranscriptMessage, normalizeTranscriptMessages } from './transcript'
import {
  importedCount,
  isTranscriptImport,
  validateTranscriptImportPermissionMode,
  validateTranscriptImportWorkspace,
} from './transcript-import'

const parentBody = z
  .object({ parentSessionId: z.string().min(1).nullable(), teamId: z.string().optional() })
  .strict()
const INVALID_PARENT =
  'Parent must be another conversation you own in this team, not nested below it'

agent.post('/conversations/:sessionId/messages/:messageId/feedback', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const messageId = c.req.param('messageId')
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))
  const rating = body.rating

  if (rating !== 'up' && rating !== 'down' && rating !== null) {
    throw new AppError(400, 'invalid_request', "rating must be 'up', 'down', or null")
  }
  const comment =
    typeof body.comment === 'string' && body.comment.trim()
      ? body.comment.trim().slice(0, 4000)
      : undefined
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation) {
    throw new AppError(404, 'not_found', 'Conversation not found')
  }
  // Feedback is a single per-message record; only the conversation owner may
  // write it, so team viewers can't overwrite each other's votes.
  if (conversation.userId !== userId) {
    throw new AppError(403, 'forbidden', 'Only the conversation owner can rate messages')
  }
  const updated = await setMessageFeedback({
    sessionId,
    ownerUserId: conversation.userId,
    messageId,
    rating,
    comment,
    voterUserId: userId,
  })

  if (!updated) {
    throw new AppError(404, 'not_found', 'Message not found')
  }
  // Only signal comment presence here — the free-text itself stays on the
  // message doc, not in the append-only events log.
  recordAgentEvent({
    conversationId: sessionId,
    event: 'message.feedback',
    userId,
    data: {
      messageId,
      rating,
      hasComment: Boolean(comment),
    },
  })

  return c.json({ ok: true })
})

agent.patch('/conversations/:sessionId/credentials', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const body = await c.req.json()
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))
  const found = await getConversationBySessionId(sessionId)
  // A Task under a Bot uses the Bot's selection, so that is the one to change.
  const stored = found && (await credentialSource(found))
  const target = stored?.sessionId ?? sessionId
  const { access, options } = await resolveAgentCredentialAccess({
    teamId,
    userId,
    selection: body.credentialAccess,
    ...(stored?.userId === userId ? { stored: stored.credentialAccess } : {}),
  })
  const conversation = await updateConversationCredentialAccess(target, userId, teamId, access)

  if (!conversation) {
    throw new AppError(404, 'not_found', 'Conversation not found')
  }
  await answerCredentialAsks(target, addedCredentialIds(stored?.credentialAccess, access))

  return c.json({ credentialAccess: credentialAccessResponse(access), options })
})

agent.patch('/conversations/:sessionId/archive', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>

  if (typeof body.archived !== 'boolean') {
    throw new AppError(400, 'invalid_request', 'archived must be a boolean')
  }
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  // What moved with it (a Bot and its chats), so clients close and hide exactly that. Someone
  // else in a Task archives it for themselves alone; a group chat they leave instead.
  const cliToken = c.get('cliToken')
  const moved =
    conversation &&
    (await archiveConversationAs(
      conversation,
      {
        source: isAgentCredential(cliToken) ? 'agent_run' : 'user',
        userId,
        ...(cliToken?.kind === 'agent' ? { agentTokenId: cliToken.id } : {}),
      },
      body.archived,
    ))

  if (!moved) throw new AppError(404, 'not_found', 'Conversation not found')
  if (body.archived) await cleanUpArchived(moved.sessionIds)
  // Only a person's archive stops the turns: an agent that archives its own Task, or the one
  // above it, is still running the turn that made the call.
  if (body.archived && !isAgentCredential(cliToken)) await stopArchivedTurns(moved.sessionIds)

  return c.json({ ok: true, archived: body.archived, ...moved })
})

// PUT { parentSessionId } nests the conversation; null or DELETE unlinks it.
agent.on(['PUT', 'DELETE'], '/conversations/:sessionId/parent', async (c) => {
  const { parentSessionId = null, teamId: candidate } =
    c.req.method === 'PUT' ? parentBody.parse(await c.req.json()) : {}
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, candidate))
  const sessionId = c.req.param('sessionId')
  // An agent token names no conversation of its own.
  const agentMove = isAgentCredential(c.get('cliToken')) ? {} : undefined
  const userId = c.get('userId')
  const result = await setConversationParent(sessionId, userId, teamId, parentSessionId, agentMove)

  if (result === 'not_found') throw new AppError(404, 'not_found', 'Conversation not found')
  if (result === 'invalid_parent') throw new AppError(400, 'invalid_parent', INVALID_PARENT)

  return c.json({ ok: true, parentSessionId })
})

agent.put('/conversations/:sessionId/transcript', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const locale = c.req.header('X-Atlas-Locale') ?? 'en-US'
  const body = await c.req.json<Record<string, unknown>>()

  validateRequestedAgentRuntime(body.agentRuntime)
  validateRequestedRuntimeId(body.runtimeId)
  const requestedWorkspace = validateTranscriptImportWorkspace(body.workspace)
  const requestedPermissionMode = validateTranscriptImportPermissionMode(body.permissionMode)
  let messages = normalizeTranscriptMessages(body.messages)
  const baseIndex = typeof body.baseIndex === 'number' ? body.baseIndex : 0

  if (!Number.isInteger(baseIndex) || baseIndex < 0) {
    throw new AppError(400, 'invalid_request', 'baseIndex must be a non-negative integer')
  }
  // Verify the caller is a member of the resolved team before tagging the
  // conversation. Every input is client-supplied (body, query, URL headers),
  // so we ask Nuphos whether the caller actually belongs to that team rather
  // than trusting any of those sources directly. If verification fails the
  // conversation is stored without a teamId rather than reassigned.
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))

  const existing = await assertConversationWritable(sessionId, userId, teamId)
  const instance =
    !existing && body.runtimeId && teamId
      ? await requireRuntimeInstance(teamId, body.runtimeId, userId)
      : undefined

  if (!existing && body.runtimeId && !teamId)
    throw new AppError(400, 'invalid_request', 'An agent requires a workspace')
  if (await isTranscriptSyncBlockedBySlackBinding(sessionId)) {
    return c.json({ ok: true, skipped: 'slack_bound' })
  }
  // Native runtimes persist their complete exchange on the server. A delayed
  // renderer snapshot must never replace it, even after the run has finished.
  // This includes new sessions: a PUT racing ahead of /chat would store the
  // first message without attribution, making /chat treat it as legacy history.
  // A local-session import is the one exception: it creates the conversation
  // with turns meant to be exactly that history, in chunks when it is long.
  const importing = isTranscriptImport(body.import === true, existing, userId, baseIndex)

  if (
    !importing &&
    isServerAuthoritativeTranscript(existing, instance?.provider ?? body.agentRuntime)
  ) {
    return c.json({ ok: true, skipped: 'server_authoritative', ...importedCount(body, existing) })
  }
  await assertTranscriptSealed(teamId ?? existing?.teamId, messages)
  if (baseIndex > 0) {
    // Same suffix protocol as /chat: hydrate the stored prefix so the sync
    // below still receives the full transcript and can't delete messages the
    // client simply hasn't loaded.
    messages = [...(await hydrateStoredPrefix(sessionId, userId, baseIndex, messages)), ...messages]
  }
  // The sync deletes whatever the body omits, and the prefix is hydrated above,
  // so only the tail can go missing — which means a shorter transcript is
  // always the stale one. A second device that ran a turn this client never saw
  // must not lose it to this client's older view. An import gets the count too.
  if (existing && messages.length < existing.messageCount) {
    return c.json({ ok: true, skipped: 'stale', ...importedCount(body, existing) })
  }
  const title =
    typeof body.title === 'string' && body.title.trim()
      ? cutTitle(await shownTitle(body.title.trim()), 120)
      : 'New chat'
  const firstMessage = getFirstTranscriptMessage(messages, title)
  const workspace =
    importing && !existing && instance && requestedWorkspace
      ? { kind: 'folder' as const, path: requestedWorkspace.path, runtimeId: instance.id }
      : undefined
  // Full Access and more connections are its person's to give: a task or agent token imports a
  // session without the first, and may only ask for fewer of the second.
  const fromAgent = isAgentCredential(c.get('cliToken'))
  const requestedAccess =
    importing && !existing
      ? await requestedCredentialAccess({
          selection: body.credentialAccess,
          fromAgent,
          conversation: existing,
          ownerUserId: userId,
          teamId,
          userId,
        })
      : undefined
  const { isNew } = await syncConversationTranscript({
    sessionId,
    userId,
    teamId,
    title,
    firstMessage,
    messages,
    locale,
    agentRuntime: instance?.provider ?? body.agentRuntime,
    runtimeId: instance?.id,
    runtimeLabel: instance?.label,
    workspace,
    ...requestedAccess,
  })

  if (importing && isNew && requestedPermissionMode) {
    const wanted = requestedPermissionMode === 'bypass'

    await startMode(sessionId, userId, wanted ? fullAccessFrom(c.get('principal')) : 'ask')
  }

  return c.json({ ok: true })
})

agent.delete('/conversations/:sessionId', async () => {
  throw new AppError(405, 'method_not_allowed', 'Conversation deletion is disabled')
})

// Receives the run's SSE frames as they are appended, in order. Used by
// trigger surfaces that mirror the live run elsewhere (e.g. the Slack stream
// translator in lib/slack/stream-sink.ts). Both callbacks are invoked
