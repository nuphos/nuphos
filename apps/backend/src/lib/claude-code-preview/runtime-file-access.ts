import { agentConversations, getReadableConversation } from '@/lib/agent/db'
import { parseLocalRuntimeId, sameRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { DeviceRuntimeSocket } from '@/lib/agent/devices/local-runtime/socket'
import { AppError } from '@/lib/errors'

import { requireRuntimeInstance } from './runtime-catalog'

import type { CrossConversationOwner } from './runtime-file-codec'
import type { RuntimeInstance } from './runtime-instances'
import type { AgentConversation } from '@/lib/agent/db'

export const runtimeFileUnavailable = () =>
  new AppError(
    503,
    'runtime_file_unavailable',
    'Could not reach the computer running this task.',
  )

export async function readLocalFile(
  teamId: string,
  actorId: string,
  runtimeId: string,
  input: string,
  timeoutMs: number,
): Promise<string> {
  const ref = parseLocalRuntimeId(runtimeId)

  if (!ref) throw runtimeFileUnavailable()
  const socket = new DeviceRuntimeSocket(
    { ...ref, actorId, teamId, purpose: 'file' },
    { bus: tunnelBus(), presence: runtimePresenceStore() },
  )

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (output?: string) => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      socket.close()
      if (output === undefined) reject(runtimeFileUnavailable())
      else resolve(output)
    }
    const timer = setTimeout(() => finish(), timeoutMs)

    socket.addEventListener('open', () => socket.send(input))
    socket.addEventListener('message', ({ data }) =>
      finish(typeof data === 'string' ? data : undefined),
    )
    socket.addEventListener('close', () => finish())
    void socket.connect()
  })
}

export async function assertLocalFileCapability(
  runtimeId: string,
  secretRead: boolean,
  isImport: boolean,
): Promise<void> {
  const ref = parseLocalRuntimeId(runtimeId)
  const presence = ref && (await runtimePresenceStore().get(ref.userId, ref.deviceId))

  if (secretRead && !presence?.status?.secureFileRead)
    throw new AppError(409, 'secure_file_read_unsupported', 'Update Desktop to fill secure inputs.')
  if (isImport && !presence?.status?.fileImport)
    throw new AppError(
      409,
      'file_import_unsupported',
      'Update the destination Desktop to import workspace files',
    )
}

export const forbiddenPath = () =>
  new AppError(403, 'forbidden_path', 'Not allowed to preview this file.')

/** Paths that can only ever resolve inside the runtime's shared workspace. */
export function isWorkspaceOnlyPath(path: string): boolean {
  return !path.startsWith('/') || path === '/workspace' || path.startsWith('/workspace/')
}

/** Whether `conversation` ran on `runtimeId`, moved off `endpointUrl`, or shares the same computer root. */
export function sameRuntimeOrDevice(
  conversation: Pick<AgentConversation, 'runtimeId' | 'previousRuntimeUrls'>,
  runtimeId: string,
  endpointUrl: string,
): boolean {
  if (conversation.runtimeId === runtimeId) return true
  if (conversation.previousRuntimeUrls?.some((url) => sameRuntimeUrl(url, endpointUrl))) return true
  const current = parseLocalRuntimeId(runtimeId)
  const source = conversation.runtimeId ? parseLocalRuntimeId(conversation.runtimeId) : undefined

  return (
    current !== undefined &&
    source !== undefined &&
    current.userId === source.userId &&
    current.deviceId === source.deviceId &&
    current.instanceId === source.instanceId
  )
}

/**
 * Resolves the runtime instance and workspace permission for `userId` reading
 * `ownerUserId`'s conversation. Mutating/secret operations stay owner-only;
 * read-only viewers without computer access stay scoped to conversation outputs.
 */
export async function resolveViewerRuntime(
  teamId: string,
  userId: string,
  ownerUserId: string,
  runtimeId: string,
  path: string,
  action: 'read' | 'list' | 'stat' | 'upload' | 'import',
  ownerOnly: boolean,
): Promise<{ instance: RuntimeInstance; endpointUserId: string; allowWorkspace: boolean }> {
  if (ownerUserId === userId)
    return {
      instance: await requireRuntimeInstance(teamId, runtimeId, userId),
      endpointUserId: userId,
      allowWorkspace: true,
    }
  if (ownerOnly) throw new AppError(404, 'not_found', 'Conversation not found')
  const viewerInstance = await requireRuntimeInstance(teamId, runtimeId, userId).catch(() => null)

  if (viewerInstance?.kind === 'local')
    return { instance: viewerInstance, endpointUserId: userId, allowWorkspace: true }
  // Reading a transcript without computer access never exposes the shared workspace or listings.
  if (action === 'list' || isWorkspaceOnlyPath(path)) throw forbiddenPath()

  return {
    instance: await requireRuntimeInstance(teamId, runtimeId, ownerUserId),
    endpointUserId: ownerUserId,
    allowWorkspace: false,
  }
}

/**
 * Authorizes read-only preview of another conversation's output directory on the
 * same computer: the viewer must have read access to that conversation in this
 * team, and the conversation must belong to this runtime or computer.
 */
export async function resolveCrossConversation(
  teamId: string,
  viewerId: string,
  runtimeId: string,
  endpointUrl: string,
  owner: CrossConversationOwner,
): Promise<AgentConversation | null> {
  let targetSessionId: string | undefined

  if ('ownerSessionId' in owner) targetSessionId = owner.ownerSessionId
  else {
    const doc = await agentConversations().findOne(
      { teamId, 'claudeCodePreview.openabSessionId': owner.ownerOpenabSessionId },
      { projection: { sessionId: 1 } },
    )

    targetSessionId = doc?.sessionId
  }
  if (!targetSessionId) return null
  const source = await getReadableConversation(targetSessionId, viewerId, teamId)

  if (!source || source.teamId !== teamId) return null
  if (!sameRuntimeOrDevice(source, runtimeId, endpointUrl)) return null

  return source
}
