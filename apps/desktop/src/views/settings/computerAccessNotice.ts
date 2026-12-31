import { t } from '../../i18n/index.ts'

import type { AgentDevice } from '../../api/device-types.ts'

/** What a teammate's computer lets the viewer do, as last seen: deviceId → access. */
export type SeenAccess = Readonly<Record<string, 'use' | 'manage'>>

export type AccessNotice = { device: AgentDevice }

/**
 * Whether this is someone else's computer the viewer was given: owners never hear of their own.
 * Since #7535 there is one level, so an older backend's 'use' and 'manage' both count as given.
 */
function granted(device: AgentDevice, viewerId: string): boolean {
  if (!device.ownerUserId || device.ownerUserId === viewerId) return false

  return device.access === 'use' || device.access === 'manage'
}

/**
 * The teammates' computers to announce, and what to remember for next time. With nothing
 * seen yet, the list is what the viewer already had: it is remembered, not announced.
 * Remembering only the current list means losing access and getting it back is news again.
 * A level remembered from before #7535 is no news either way.
 */
export function freshAccess(
  seen: SeenAccess | null,
  devices: readonly AgentDevice[],
  viewerId: string,
): { notices: AccessNotice[]; next: SeenAccess } {
  const next: Record<string, 'use' | 'manage'> = {}
  const notices: AccessNotice[] = []

  for (const device of devices) {
    if (!granted(device, viewerId)) continue
    next[device.deviceId] = 'use'
    if (seen && !seen[device.deviceId]) notices.push({ device })
  }

  return { notices, next }
}

/** A remembered list read back; anything unreadable counts as nothing seen yet. */
export function parseSeenAccess(raw: string | null): SeenAccess | null {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)

    if (!value || typeof value !== 'object' || Array.isArray(value)) return null

    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, 'use' | 'manage'] => entry[1] === 'use' || entry[1] === 'manage',
      ),
    )
  } catch {
    return null
  }
}

/**
 * What a team's list is compared with. Only the viewer's very first look anywhere is
 * remembered without a word; a team first opened after that has seen nothing yet, so what
 * it shares with them is news.
 */
export function seenBefore(raw: string | null, lookedBefore: boolean): SeenAccess | null {
  return parseSeenAccess(raw) ?? (lookedBefore ? {} : null)
}

/**
 * On the viewer's very first look, their other teams with nothing saved yet. Each gets a
 * starting list then, so what they already had there is not news when that team is opened.
 */
export function teamsToSeed(
  teamIds: readonly string[],
  currentTeamId: string,
  saved: (teamId: string) => boolean,
): string[] {
  return teamIds.filter((teamId) => teamId !== currentTeamId && !saved(teamId))
}

/** A notice is written once more, so a notice that could not be shown comes back next time. */
export function forgetSeen(raw: string | null, deviceId: string): SeenAccess | null {
  const seen = parseSeenAccess(raw)

  if (!seen) return null
  const { [deviceId]: _dropped, ...rest } = seen

  return rest
}

/** What the notice says. */
export function noticeWords(notice: AccessNotice): { title: string; body: string } {
  return {
    title: t('{computer} is now shared with you', { computer: notice.device.label }),
    body: t('Your Bots and tasks can run on it now. Pick it when you start a chat.'),
  }
}
