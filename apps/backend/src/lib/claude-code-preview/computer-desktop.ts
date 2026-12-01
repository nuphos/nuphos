// A `computer` request hands a computer's desktop to a person: by default the one the
// conversation's agent runs on, or another computer selected for the conversation, such
// as the one a page was opened on. That computer opens it as it does when its owner opens
// it by hand, and the card names that display.
import { getConversationBySessionId } from '@/lib/agent/db'
import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { openLocalDesktop } from '@/lib/agent/devices/local-runtime/instances'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { getAgentDevice } from '@/lib/agent/devices/store'

import type { ComputerDesktop } from '@/lib/agent/db/pending-decision'

type Computer = { userId: string; deviceId: string }

/** Opens a display on `ref` for the session, as runtime-desktop.ts does when its owner opens it by hand. */
async function openOn(teamId: string, actorId: string, ref: Computer, sessionId: string) {
  const status = (await runtimePresenceStore().get(ref.userId, ref.deviceId))?.status

  // Only a host whose bundle opens desktops on request says so.
  if (status?.desktopOpen !== true) throw new Error('no desktop to open')

  return { display: await openLocalDesktop({ ...ref, actorId, teamId }, sessionId) }
}

export const NO_DESKTOP =
  'This computer has no desktop to hand over: it has no desktop pool or screen to share, or it is offline. ' +
  'Ask with another category instead, e.g. a `credential` card for the details you need.'

/**
 * The display a `computer` card shows, or why there is none. `device` names another
 * computer the conversation may use, with its owner.
 */
export async function computerDesktop(
  teamId: string,
  sessionId: string,
  device?: Computer,
  open = openOn,
): Promise<ComputerDesktop | string> {
  const conversation = await getConversationBySessionId(sessionId)
  const own = conversation?.runtimeId ? parseLocalRuntimeId(conversation.runtimeId) : undefined
  const ref = device ?? own

  if (!conversation || !ref) return NO_DESKTOP
  const found = await getAgentDevice(ref.userId, ref.deviceId)

  if (!found) return NO_DESKTOP
  const opened = await open(teamId, conversation.userId, ref, sessionId).catch(() => undefined)

  if (!opened) return NO_DESKTOP
  const other = own?.deviceId !== ref.deviceId || own.userId !== ref.userId

  return {
    deviceId: ref.deviceId,
    display: opened.display,
    title: found.label,
    ...(other ? { userId: ref.userId } : {}),
  }
}
