// A conversation on a Box may use the Box's one desktop (see the host's
// desktop-session.mjs). The host reports each session using it in its tunnel
// status; this folds the conversation's into its runtime snapshot as a
// tool entry, so clients show it the way they show a running shell. Nothing is
// stored: when the desktop goes, so does the entry.

import { agentConversations } from '@/lib/agent/db/shared'
import { deviceOwner } from '@/lib/agent/devices/box-access'
import { localRuntimeId, parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { desktopApp } from '@/lib/agent/devices/local-runtime/first-host-version'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { getAgentDevice } from '@/lib/agent/devices/store'

import { hostOutdated } from './host-minimum-version'

import type { OutdatedHost } from './host-minimum-version'
import type { SessionExecutionState } from './runtime-execution-snapshot'
import type { LocalRuntimeRef } from '@/lib/agent/devices/local-runtime/address'
import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'

export type DesktopOwner = { sessionId: string; runtimeId?: string | null }
type DeviceLabel = (userId: string, deviceId: string) => Promise<string | undefined>

const storedLabel: DeviceLabel = async (userId, deviceId) =>
  (await getAgentDevice(userId, deviceId))?.label

/** The conversation's desktops, and whether its Box runs a desktop pool it could open one from. */
export type SessionDesktops = {
  tools: NonNullable<SessionExecutionState['tools']>
  canOpen: boolean
}

const NONE: SessionDesktops = { tools: [], canOpen: false }

/** Each entry's title names the machine and the display, e.g. "Box 1 · :3". */
export async function sessionDesktops(
  conversation: DesktopOwner,
  deviceLabel = storedLabel,
): Promise<SessionDesktops> {
  const ref = conversation.runtimeId ? parseLocalRuntimeId(conversation.runtimeId) : undefined

  if (!ref) return NONE
  // A host reports `desktops` only where it runs a desktop pool, and `desktopOpen`
  // only from the bundle that opens one on request; older Boxes show no entry.
  const status = (await runtimePresenceStore().get(ref.userId, ref.deviceId))?.status
  const canOpen = status?.desktopOpen === true
  const desktops = (status?.desktops ?? []).filter(
    (desktop) => desktop.sessionId === conversation.sessionId,
  )

  if (!desktops.length) return { tools: [], canOpen }
  const label = (await deviceLabel(ref.userId, ref.deviceId)) ?? 'Desktop'

  return {
    canOpen,
    tools: desktops.map((desktop) => ({
      id: `desktop:${String(desktop.display)}`,
      kind: 'desktop',
      title: `${label} · :${String(desktop.display)}`,
      status: 'running',
      desktop: { display: desktop.display, deviceId: ref.deviceId },
    })),
  }
}

/** The snapshot with the conversation's desktops appended; unchanged when it has none and can open none. */
export function withDesktops<T extends SessionExecutionState>(
  snapshot: T,
  { tools, canOpen }: SessionDesktops,
): T {
  if (!canOpen && !tools.length) return snapshot

  return {
    ...snapshot,
    ...(canOpen && { canOpenDesktop: true }),
    ...(tools.length && { tools: [...(snapshot.tools ?? []), ...tools] }),
  }
}

export type BoxDesktop = { display: number; sessionId: string; title: string }
type Conversation = { sessionId: string; userId: string; teamId?: string; title: string }
type ConversationsOf = (sessionIds: string[]) => Promise<Conversation[]>

const storedConversations: ConversationsOf = (sessionIds) =>
  agentConversations()
    .find(
      { sessionId: { $in: sessionIds } },
      { projection: { _id: 0, sessionId: 1, userId: 1, teamId: 1, title: 1 } },
    )
    .toArray()

/**
 * The session displays on a Box that the viewer may watch: those of their own conversations
 * in this team, the same rule the desktop stream enforces. Others' displays are left out.
 */
export async function boxDesktops(
  ownerId: string,
  deviceId: string,
  viewerId: string,
  teamId: string | undefined,
  conversationsOf = storedConversations,
): Promise<BoxDesktop[]> {
  const desktops = (await runtimePresenceStore().get(ownerId, deviceId))?.status?.desktops ?? []

  if (!desktops.length) return []
  const own = new Map(
    (await conversationsOf(desktops.map((desktop) => desktop.sessionId)))
      .filter((conversation) => conversation.userId === viewerId && conversation.teamId === teamId)
      .map((conversation) => [conversation.sessionId, conversation.title]),
  )

  return desktops
    .filter((desktop) => own.has(desktop.sessionId))
    .map((desktop) => ({ ...desktop, title: own.get(desktop.sessionId) ?? '' }))
    .sort((a, b) => a.display - b.display)
}

type MemoryProtectionSetting = { enabled: boolean; stopDocker: boolean }

function computerSwitches(
  status: LocalRuntimeStatus | undefined,
  recorded: { autoInstall?: boolean; memoryProtection?: MemoryProtectionSetting },
) {
  // An online host that leaves the switch out has none (a read-only install, a host without
  // self-update), so the record only stands in while it is offline.
  const autoInstall = status ? status.autoInstall : recorded.autoInstall
  const memoryProtection = status?.memoryProtection ?? recorded.memoryProtection

  return {
    ...(typeof autoInstall === 'boolean' ? { autoInstall } : {}),
    ...(memoryProtection ? { memoryProtection } : {}),
  }
}

/**
 * What the device list tells the person whose computer it is: the runtime id it opens its
 * desktop by (runtime-desktop.ts), when its host opens one on request, and the Nuphos Desktop
 * running it with the update it found (computer-app-update.ts). The runtime id names the
 * computer, which needs no agent for it: the catalog lists a runtime only per installed agent.
 * A Box is the same, also for whoever manages it, and its host updates itself. Everyone who sees a computer
 * is told when the Nuphos on it should be updated (host-minimum-version.ts).
 */
export async function ownComputer(
  {
    userId,
    deviceId,
    autoInstall: recorded,
    memoryProtection: recordedMemoryProtection,
    managesBox,
    box,
  }: LocalRuntimeRef & {
    box?: { createdBy?: string }
    autoInstall?: boolean
    memoryProtection?: MemoryProtectionSetting
    /** The viewer manages this Box, so its desktop opens for them too (runtime-desktop.ts). */
    managesBox?: boolean
  },
  viewerId: string,
  presence = runtimePresenceStore(),
): Promise<{
  desktopRuntimeId?: string
  app?: NonNullable<LocalRuntimeStatus['app']>
  outdated?: OutdatedHost
  autoInstall?: boolean
  memoryProtection?: MemoryProtectionSetting
  customAgentRemote?: true
  /** The agents the viewer may give a custom provider from here; absent when it cannot. */
  customProviders?: string[]
}> {
  const present = await presence.get(userId, deviceId)
  const old = hostOutdated(present)
  // Offline, the card shows each switch as it was last reported and cannot change it.
  const outdated = {
    ...(old ? { outdated: old } : {}),
    ...(present?.status?.customProviders
      ? { customProviders: present.status.customProviders }
      : {}),
    ...computerSwitches(present?.status, {
      autoInstall: recorded,
      memoryProtection: recordedMemoryProtection,
    }),
  }

  if (userId !== viewerId && !managesBox) return outdated
  const status = present?.status
  const app = desktopApp(status)

  return {
    ...(status?.desktopOpen === true
      ? { desktopRuntimeId: localRuntimeId({ userId, deviceId, provider: 'claude-code' }) }
      : {}),
    ...(app ? { app } : {}),
    // Its owner alone may send it a Custom ACP (routes-device-custom-agent.ts).
    ...(deviceOwner({ userId, box }) === viewerId && status?.customAgentRemote
      ? { customAgentRemote: true }
      : {}),
    ...outdated,
  }
}

export async function withSessionDesktops<T extends SessionExecutionState>(
  snapshot: T,
  conversation: DesktopOwner,
  deviceLabel = storedLabel,
): Promise<T> {
  return withDesktops(snapshot, await sessionDesktops(conversation, deviceLabel))
}

/**
 * For a running turn, whose snapshots arrive synchronously: the desktops looked up
 * before its first frame, refreshed in the background on each use. A frame may
 * lag a desktop that just appeared or went; the next one carries it.
 */
export async function desktopTracker(conversation: DesktopOwner, deviceLabel = storedLabel) {
  const lookup = () => sessionDesktops(conversation, deviceLabel)
  let known = await lookup().catch(() => NONE)
  let refreshing: Promise<void> | undefined

  return {
    with<T extends SessionExecutionState>(snapshot: T): T {
      refreshing ??= lookup()
        .then((desktops) => {
          known = desktops
        })
        .catch(() => undefined)
        .finally(() => {
          refreshing = undefined
        })

      return withDesktops(snapshot, known)
    },
  }
}
