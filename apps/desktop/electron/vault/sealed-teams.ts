// What this computer keeps to work for end-to-end encrypted teams (nuphos/nuphos#7150): how it
// reads their keys, which teams it has worked for sealed, and which calls it ran. Encryption is
// never turned off, so from then on it runs nothing for such a team that came unsealed.

import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Keys } from './turns.ts'

export type SealedTeams = ReturnType<typeof sealedTeams>

/** `encrypts` tells what the app on this computer knows of a team, or without one of any. */
export function sealedTeams(
  keys: Keys,
  dir: string,
  deviceId: () => string,
  encrypts: (teamId?: string) => boolean = () => false,
) {
  const teams = notes(path.join(dir, 'sealed-teams'))
  const calls = notes(path.join(dir, 'sealed-calls'))

  return {
    keys,
    deviceId,
    remember(teamId: string) {
      kept(() => teams.add(teamId))
    },
    /**
     * Whether unsealed work may run here: not when it names no team, which could be any of them,
     * nor when what this computer kept cannot be read.
     */
    takesPlain(teamId?: string) {
      if (encrypts(teamId)) return false
      try {
        return teamId ? !teams.has(teamId) : teams.all().length === 0
      } catch {
        return false
      }
    },
    /** Whether the call `id` is new here. A call is forgotten `keptMs` after it ran. */
    first(id: string, keptMs: number) {
      return kept(() => {
        calls.forget(Date.now() - keptMs)

        return calls.add(id)
      })
    },
  }
}

/**
 * Names the disk's error by its code alone: its text holds a local path, and this goes to the
 * chat. The backend knows a full disk by the code (`DISK_FULL`).
 */
function kept<T>(work: () => T): T {
  try {
    return work()
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code ?? 'unknown error'

    throw new Error(
      `This computer cannot save what it needs for an encrypted team (${code}). Check its disk space and the permissions of its Nuphos folder.`,
      { cause },
    )
  }
}

/** Ids kept as one empty file each, so a restart or a second app on the folder loses none. */
export function notes(dir: string) {
  const named = (id: string) => createHash('sha256').update(id).digest('hex')
  const ignoring = (code: string, error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== code) throw error
  }
  const all = () => {
    try {
      return readdirSync(dir)
    } catch (error) {
      ignoring('ENOENT', error)

      return []
    }
  }

  return {
    all,
    has: (id: string) => all().includes(named(id)),
    /** Keeps `id`; false when it was kept already. */
    add(id: string) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      try {
        writeFileSync(path.join(dir, named(id)), '', { flag: 'wx', mode: 0o600 })

        return true
      } catch (error) {
        ignoring('EEXIST', error)

        return false
      }
    },
    forget(before: number) {
      for (const name of all()) {
        const file = path.join(dir, name)

        if ((statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? before) < before)
          rmSync(file, { force: true })
      }
    },
  }
}
