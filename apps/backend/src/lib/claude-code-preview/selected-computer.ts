// Another computer a `computer` card may hand over: one selected for the conversation.
// Its own module, apart from conversation-computer.ts, which the conversation store imports.
import { requireShellAccess } from '@/lib/agent/devices/manage-access'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'

import type { ConversationAccessFields } from '@/lib/agent/devices/conversation-computer'
import type { LocalRuntimeRef } from '@/lib/agent/devices/local-runtime/address'

/**
 * Another computer selected for the conversation, with its owner, while the conversation's
 * owner may still run things on it; undefined once it is deselected or they lose it.
 */
export async function selectedComputer(
  conversation: ConversationAccessFields & { sessionId: string },
  deviceId: string,
): Promise<LocalRuntimeRef | undefined> {
  const { userId, sessionId, teamId } = conversation
  const { deviceIds } = await getAgentCredentialAccess({ userId, sessionId }, teamId ?? '')

  if (!deviceIds.includes(deviceId)) return undefined
  const device = await requireShellAccess(userId, teamId, deviceId, 'exec').catch(() => null)

  return device ? { userId: device.userId, deviceId } : undefined
}
