// A `computer` request hands a computer's desktop to a person: the one the conversation's
// agent runs on, or another computer selected for the conversation, such as the one a
// page was opened on. It opens as it does when the owner opens it by hand, and the card
// names that computer and display.
import { getConversationBySessionId } from '@/lib/agent/db'
import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { getAgentDevice } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'

import { openRuntimeDesktop } from './runtime-desktop'
import { selectedComputer } from './selected-computer'

import type { ComputerDesktop } from '@/lib/agent/db/pending-decision'

export const NO_DESKTOP =
  'This computer has no desktop to hand over: it has no desktop pool or screen to share, or it is offline. ' +
  'Ask with another category instead, e.g. a `credential` card for the details you need.'

/** The display a `computer` card shows, or why there is none. `device` names another computer. */
export async function computerDesktop(
  teamId: string,
  sessionId: string,
  device?: string,
  open = openRuntimeDesktop,
): Promise<ComputerDesktop | string> {
  const conversation = await getConversationBySessionId(sessionId)

  if (!conversation) return NO_DESKTOP
  // A Task in the cloud has no computer of its own, but may still hand over a selected one.
  const own = conversation.runtimeId ? parseLocalRuntimeId(conversation.runtimeId) : undefined
  const ref =
    device && device !== own?.deviceId ? await selectedComputer(conversation, device) : own

  if (!ref)
    return device
      ? `Computer ${device} is not selected for this conversation; pass the deviceId of a selected computer in \`device\`, or omit it for your own.`
      : NO_DESKTOP
  const found = await getAgentDevice(ref.userId, ref.deviceId)

  if (!found) return NO_DESKTOP
  try {
    const opened = await open(teamId, conversation.userId, sessionId, {
      device: ref.deviceId,
    })

    return {
      deviceId: ref.deviceId,
      display: opened.display,
      title: found.label,
    }
  } catch (error) {
    // A non-404 AppError carries the computer's own refusal (e.g. missing macOS permission
    // or an older CLI host's busy-screen lock); surface it instead of claiming no desktop.
    return error instanceof AppError && error.status !== 404 && error.message
      ? error.message
      : NO_DESKTOP
  }
}
