import { agentConversations, getReadableConversation } from '@/lib/agent/db'
import { parseLocalRuntimeId, sameRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { DeviceRuntimeSocket } from '@/lib/agent/devices/local-runtime/socket'
import { AppError } from '@/lib/errors'

import type { CrossConversationOwner } from './runtime-file-codec'
import type { AgentConversation } from '@/lib/agent/db'

export const runtimeFileUnavailable = () =>
  new AppError(503, 'runtime_file_unavailable', 'Could not reach the computer running this task.')

export const forbiddenPath = () =>
  new AppError(403, 'forbidden_path', 'Not allowed to preview this file.')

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
 * Authorizes read-only preview of another conversation's output directory on
 * the same computer: the source conversation must belong to the same owner in
 * this team and run on this runtime or computer.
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

  // Reading a transcript does not grant access to another user's runtime filesystem.
  if (!source || source.teamId !== teamId || source.userId !== viewerId) return null
  if (!sameRuntimeOrDevice(source, runtimeId, endpointUrl)) return null

  return source
}
