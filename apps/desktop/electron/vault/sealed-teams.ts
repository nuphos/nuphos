// What this computer keeps to work for end-to-end encrypted teams (nuphos/nuphos#7150): how it
// reads their keys, and which teams it has worked for sealed. Encryption is never turned off, so
// from then on it runs nothing for such a team that came unsealed.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Keys } from './turns.ts'

export type SealedTeams = ReturnType<typeof sealedTeams>

export function sealedTeams(keys: Keys, dir: string, deviceId: () => string) {
  const file = path.join(dir, 'sealed-teams.json')
  let held: Set<string> | undefined
  const teams = () => {
    held ??= new Set(saved(file))

    return held
  }
  const ran = new Map<string, number>()

  return {
    keys,
    deviceId,
    remember(teamId: string) {
      if (teams().has(teamId)) return
      mkdirSync(dir, { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify([...teams(), teamId]), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
      teams().add(teamId)
    },
    /** Whether unsealed work may run here. Work that names no team could be for any of them. */
    takesPlain: (teamId?: string) => (teamId ? !teams().has(teamId) : teams().size === 0),
    /** Whether the call `id` is new here. A call is forgotten `keptMs` after it ran. */
    first(id: string, keptMs: number) {
      const now = Date.now()

      for (const [one, at] of ran) if (now - at > keptMs) ran.delete(one)
      if (ran.has(id)) return false
      ran.set(id, now)

      return true
    },
  }
}

function saved(file: string): string[] {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as string[]
  } catch {
    // None yet.
    return []
  }
}
