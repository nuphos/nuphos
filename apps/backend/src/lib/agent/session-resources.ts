import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'

import { agentConversations, getConversationBySessionId, resourceLinks, storeResource } from './db'
import { resolveConversationAccess } from './devices/conversation-computer'
import { linkFields } from './resource-updates'
import { resolveResource } from './session-resource-lookup'
import { unlinkSessionThread } from './session-thread-resources'

import type { AgentConversation } from './db'
import type { PullHealth } from './github-pull-health'
import type { ResolvedResource } from './session-resource-lookup'

export const sessionResourceInput = z.discriminatedUnion('provider', [
  z
    .object({
      provider: z.literal('github'),
      installationId: z.number().int().positive(),
      repository: z
        .string()
        .regex(/^[\w.-]+\/[\w.-]+$/)
        .max(200),
      number: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      provider: z.literal('gitlab'),
      bindingId: z.string().regex(/^[a-f\d]{24}$/i),
      /** The project's numeric id or its full path, e.g. `group/sub/project`. */
      project: z
        .string()
        .regex(/^(\d+|[\w.-]+(\/[\w.-]+)+)$/)
        .max(300),
      iid: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      provider: z.literal('linear'),
      workspaceId: z.string().regex(/^[a-f\d]{24}$/i),
      issueId: z.string().min(1).max(100),
    })
    .strict(),
])

export type SessionResource = {
  id: string
  key: string
  provider: 'github' | 'gitlab' | 'linear'
  integrationId: string
  resourceId: string
  title: string
  url: string
  state: string
  /** Linear workflow state type (backlog, unstarted, started, completed, canceled, triage). */
  stateType?: string
  repository?: string
  number?: number
  /** What blocks an open PR, kept current by GitHub webhooks; null or absent when nothing does. */
  health?: PullHealth | null
  /** An open pull request still marked as a draft. */
  draft?: boolean
  /** When a linked pull request was merged, as GitHub reports it. */
  mergedAt?: string
  /** A GitHub issue rather than a pull request; absent for pull requests. */
  kind?: 'issue'
  linkedAt: string
  /** When a read last checked the provider for changes webhooks may have missed. */
  checkedAt?: string
}
export type ResourceActor = { userId: string; teamId: string; sessionId: string }

export async function resourceConversation(actor: ResourceActor, manage = false) {
  const conversation = await getConversationBySessionId(actor.sessionId)

  if (
    !conversation ||
    conversation.teamId !== actor.teamId ||
    !(await getTeamMembership(actor.userId, actor.teamId)) ||
    !(await resolveConversationAccess(conversation, actor.userId))
  ) {
    throw new AppError(404, 'not_found', 'Conversation not found')
  }
  if (manage && (conversation.userId !== actor.userId || conversation.archivedAt)) {
    throw new AppError(403, 'forbidden', 'Only the conversation owner can change resource bindings')
  }

  return conversation
}

export async function bindSessionResource(
  actor: ResourceActor,
  input: z.infer<typeof sessionResourceInput>,
) {
  const conversation = await resourceConversation(actor, true)
  const resolved = await resolveResource(conversation, actor.userId, input)
  const key = `${resolved.provider}/${resolved.integrationId}/${resolved.resourceId}`
  const existing = conversation.linkedResources?.find((resource) => resource.key === key)

  // Linking again is how a caller asks for current state when no webhook reached us.
  if (existing) return writeFreshResource(actor.sessionId, existing, resolved)
  const resource: SessionResource = {
    ...resolved,
    key,
    id: randomUUID(),
    linkedAt: new Date().toISOString(),
  }

  return storeResource(actor, resource)
}

export async function unlinkSessionResource(actor: ResourceActor, id: string) {
  const conversation = await resourceConversation(actor, true)
  // The resource list exposes both the stable provider key and the binding UUID.
  const bindingId = conversation.linkedResources?.find((entry) => entry.key === id)?.id ?? id

  await Promise.all([
    removeBinding(conversation, bindingId),
    unlinkSessionThread(actor.sessionId, id),
  ])

  return { ok: true }
}

export async function removeBinding(conversation: AgentConversation, id: string) {
  const { sessionId, teamId } = conversation
  const removed = await agentConversations().updateOne(
    { sessionId, teamId },
    { $pull: { linkedResources: { id } } },
  )

  if (removed.modifiedCount && !conversation.resourceLinkRevision) return true

  const key = conversation.linkedResources?.find((link) => link.id === id)?.key
  const row = await resourceLinks().deleteOne({
    conversationId: conversation._id,
    sessionId,
    teamId,
    ...(key && removed.modifiedCount ? { 'resource.key': key } : { 'resource.id': id }),
  })

  return Boolean(removed.modifiedCount || row.deletedCount)
}

/** The bind input that looks a stored resource up again. */
function lookupInput(resource: SessionResource): z.infer<typeof sessionResourceInput> {
  if (resource.provider === 'github')
    return {
      provider: 'github',
      installationId: Number(resource.integrationId),
      repository: resource.repository!,
      number: resource.number!,
    }
  if (resource.provider === 'gitlab')
    return {
      provider: 'gitlab',
      bindingId: resource.integrationId,
      project: resource.resourceId.split('/')[0]!,
      iid: resource.number!,
    }

  return { provider: 'linear', workspaceId: resource.integrationId, issueId: resource.resourceId }
}

export async function refreshSessionResource(
  conversation: AgentConversation,
  resource: SessionResource,
) {
  const fresh = await resolveResource(
    conversation,
    conversation.userId,
    lookupInput(resource),
    resource,
  )

  return writeFreshResource(conversation.sessionId, resource, fresh)
}

async function writeFreshResource(
  sessionId: string,
  resource: SessionResource,
  fresh: ResolvedResource,
): Promise<SessionResource> {
  if (fresh.resourceId !== resource.resourceId)
    throw new AppError(409, 'resource_changed', 'Resource identity changed')
  const changes = {
    title: fresh.title,
    state: fresh.state,
    url: fresh.url,
    ...(fresh.stateType ? { stateType: fresh.stateType } : {}),
    ...('health' in fresh ? { health: fresh.health } : {}),
    ...('draft' in fresh ? { draft: fresh.draft } : {}),
    ...(fresh.mergedAt ? { mergedAt: fresh.mergedAt } : {}),
  }

  const updated = await agentConversations().updateOne(
    { sessionId, 'linkedResources.id': resource.id },
    { $set: linkFields('linkedResources.$.', changes) },
  )

  if (updated.matchedCount === 0)
    await resourceLinks().updateOne(
      { sessionId, 'resource.id': resource.id },
      { $set: linkFields('resource.', changes) },
    )

  return { ...resource, ...fresh }
}
