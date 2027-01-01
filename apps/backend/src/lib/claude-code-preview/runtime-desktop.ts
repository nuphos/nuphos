// The desktop of a conversation's Box, streamed to the conversation's owner:
// the client's WebSocket carries RFB bytes as base64 text frames, which the
// device tunnel relays to the host's VNC server for that display: a Box's Xvnc,
// or a Mac's own screen from the bundle's mac-screen-host (see the host's
// mac-screen.ts and vnc-stream.ts). The first frame tells the host the session,
// the display and the viewer; the host connects only if the desktop is open
// for that session. The viewer only watches until a control frame hands the desktop
// to them: this route drops their input messages until then, whatever their
// client does, and on a Box the host turns the frame into the lock that pauses
// the agent's input tools on that display. The stream closing hands it back.
// Links carry ids only: the route is the authorization. It admits the owner, and a
// teammate who may reply in it to watch; they take over only what a `computer` card hands.
// Every session on a Box runs as one Unix user, so whoever may use the Box can already
// reach its displays through their own agents; a shared Box still hands its desktop over
// (computer-desktop.ts, desktop-invitation.ts, runtime-desktop-stream.ts; the host's
// desktop-session.mjs keeps each display to that user). A Mac asks
// for no account: it shows its screen only to the Nuphos process that started
// its host, and that process streams it only to the account signed in on the Mac.
import { getReadableConversation } from '@/lib/agent/db'
import { allows, deviceAccess } from '@/lib/agent/devices/box-access'
import { localRuntimeId, parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { openLocalDesktop } from '@/lib/agent/devices/local-runtime/instances'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { getAgentDevice } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { assertTakesFiles } from '@/lib/file-transfer/admission'

import { cardComputer, desktopInvitation } from './desktop-invitation'
import { requireRuntimeInstance } from './runtime-catalog'

import type { Invited } from './desktop-invitation'
import type { LocalRuntimeRef } from '@/lib/agent/devices/local-runtime/address'

export type RuntimeDesktopTarget = {
  userId: string
  deviceId: string
  teamId: string
  sessionId: string
  display: number
  /** Who is watching: named in the lock when they take over, never a secret. */
  viewer: string
  /** A dock browser tab instead of a display: the Desktop's `browserView` stream serves it. */
  tab?: { id: string; width: number; height: number }
  /** A teammate who may reply: they watch, and take over while an open `computer` card names the display. */
  invited?: Invited
}

const notFound = () => new AppError(404, 'not_found', 'Conversation desktop not found')

/**
 * Whose desktop: a conversation's, by its session id, or a computer's own,
 * opened from its runtime without a conversation.
 */
export type DesktopOwner = string | { runtimeId: string }

/** The host's status rejects a longer session id (protocol.ts), which would drop the whole report. */
const MAX_SESSION_ID = 128

/**
 * The lock id a computer's own desktop goes by. It names the computer, not the
 * agent, so every agent on one Mac or Box opens the same desktop (a Mac has one
 * screen). No conversation id has this prefix, so the lock is never a session's.
 */
export function runtimeDesktopSessionId({ userId, deviceId }: LocalRuntimeRef): string {
  return `runtime:${localRuntimeId({ userId, deviceId, provider: 'claude-code' })}`
}

/** The computer's desktops as its host reports them; none where it has no pool. */
async function desktopHost(
  ref: LocalRuntimeRef,
  sessionId: string,
  presence: ReturnType<typeof runtimePresenceStore>,
  invited?: Invited,
) {
  if (sessionId.length > MAX_SESSION_ID) throw notFound()
  const status = (await presence.get(ref.userId, ref.deviceId))?.status

  return {
    ref,
    sessionId,
    desktops: status?.desktops,
    canOpen: status?.desktopOpen === true,
    ownScreen: status?.ownScreen === true,
    invited,
  }
}

/**
 * The conversation's Box for its owner, or a computer for the person it belongs to.
 * With `display`, also for a teammate who may reply in the conversation. With `device`,
 * another computer the conversation's `computer` card hands over, or opens one for.
 */
async function ownedDesktopHost(
  teamId: string,
  userId: string,
  owner: DesktopOwner,
  presence: ReturnType<typeof runtimePresenceStore>,
  display?: number,
  device?: string,
) {
  await assertTakesFiles(teamId, 'shows no screen of its computers')
  if (typeof owner !== 'string') {
    const ref = parseLocalRuntimeId(owner.runtimeId)

    if (!ref) throw notFound()
    // The computer itself, with or without an agent on it.
    const device = await getAgentDevice(ref.userId, ref.deviceId)

    // Someone's own computer opens only for them. A Box opens only in its own team, for
    // whoever uses it there, as its desktop always did; its other members open theirs
    // through a conversation.
    if (
      !device ||
      !(device.box ? allows(deviceAccess(device, userId, teamId), 'use') : ref.userId === userId)
    )
      throw notFound()

    return desktopHost(ref, runtimeDesktopSessionId(ref), presence)
  }
  const conversation = await getReadableConversation(owner, userId, teamId)

  if (!conversation || conversation.teamId !== teamId) throw notFound()
  const ref = conversation.runtimeId ? parseLocalRuntimeId(conversation.runtimeId) : undefined

  if (device && device !== ref?.deviceId) {
    const other = await cardComputer(conversation, device, display, userId)

    if (!other) throw notFound()

    return desktopHost(other.ref, owner, presence, other.invited)
  }
  if (!ref || !conversation.runtimeId) throw notFound()
  if (conversation.userId !== userId) {
    const invited =
      display === undefined
        ? undefined
        : await desktopInvitation(conversation, ref, display, userId)

    if (!invited) throw notFound()

    return desktopHost(ref, owner, presence, invited)
  }
  // The same access the runtime terminal requires; a local runtime admits only its owner.
  await requireRuntimeInstance(teamId, conversation.runtimeId, userId)

  return desktopHost(ref, owner, presence)
}

/** The owner or an invited teammate, for a display the host reports as held by this conversation or computer. */
export async function runtimeDesktopTarget(
  teamId: string,
  userId: string,
  owner: DesktopOwner,
  displayParam: string,
  presence = runtimePresenceStore(),
  device?: string,
  /** A viewer connecting passes it; the invitation recheck does not, so it never opens. */
  open?: typeof openLocalDesktop,
): Promise<RuntimeDesktopTarget> {
  const display = Number(displayParam)
  const host = await ownedDesktopHost(teamId, userId, owner, presence, display, device)
  const { ref, sessionId, invited } = host
  // A desktop nobody watched may be gone: a Mac's screen host leaves a minute after its
  // last viewer, while the host still lists the lock for three. Whoever may open it by hand
  // opens it again on connecting, or a card shown later never connects. Another display
  // than the one asked for is the host's answer; this stream just isn't it.
  let refusal: unknown
  const reopened =
    open !== undefined &&
    (await openRuntimeDesktop(teamId, userId, owner, { presence, open, device }).then(
      (opened) => opened.display === display,
      (error: unknown) => {
        refusal = error

        return false
      },
    ))

  // A computer that refuses its own screen has none to connect to, though it may still list the
  // session. A pool desktop can refuse to open (its panel is gone) and still be running.
  if (
    (host.ownScreen && refusal instanceof AppError && refusal.code === 'agent_instance_failed') ||
    (!reopened &&
      !(host.desktops ?? []).some(
        (desktop) => desktop.display === display && desktop.sessionId === sessionId,
      ))
  )
    // The host's own refusal (a missing permission) says why; not-found says nothing.
    throw refusal instanceof AppError && refusal.status !== 404 ? refusal : notFound()

  return {
    userId: ref.userId,
    deviceId: ref.deviceId,
    teamId,
    sessionId,
    display,
    viewer: userId,
    ...(invited && { invited }),
  }
}

/**
 * The owner opens the desktop by hand: the Box joins its one desktop as the
 * agent's desktop tool does, starting it if it is not running yet (a Mac
 * hands over its screen). It then shows up in the runtime snapshot like any other.
 */
export async function openRuntimeDesktop(
  teamId: string,
  userId: string,
  owner: DesktopOwner,
  deps: {
    presence?: ReturnType<typeof runtimePresenceStore>
    open?: typeof openLocalDesktop
    /** Another computer selected for the conversation, for a `computer` card. */
    device?: string
  } = {},
): Promise<{ display: number }> {
  const { ref, sessionId, canOpen } = await ownedDesktopHost(
    teamId,
    userId,
    owner,
    deps.presence ?? runtimePresenceStore(),
    undefined,
    deps.device,
  )

  // Only a host whose bundle opens desktops on request says so.
  if (!canOpen) throw notFound()
  // Always the host, even for a display it reports held: its desktop may have
  // exited since (a Mac's screen host leaves a minute after its last viewer,
  // while the lock stays for three), and opening brings it back.
  const target = { userId: ref.userId, actorId: userId, deviceId: ref.deviceId, teamId }

  return { display: await (deps.open ?? openLocalDesktop)(target, sessionId) }
}
