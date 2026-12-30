import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'

import { safeJoinUnder } from './safe-path'

const readers = new Map<string, number>()
const REPLACED_TREE_GRACE_MS = 10 * 60_000

export function resolveCacheDirectory(base: string): string {
  try {
    const name = readFileSync(`${base}.current`, 'utf8')

    if (path.basename(name) !== name || !name.startsWith(`${path.basename(base)}.version-`)) {
      throw new Error('Invalid skill cache version')
    }

    return safeJoinUnder(path.dirname(base), name)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err

    return base
  }
}

export async function withCacheDirectories<T>(
  directories: string[],
  read: () => Promise<T>,
): Promise<T> {
  for (const dir of directories) readers.set(dir, (readers.get(dir) ?? 0) + 1)
  try {
    return await read()
  } finally {
    for (const dir of directories) {
      const remaining = (readers.get(dir) ?? 1) - 1

      if (remaining) readers.set(dir, remaining)
      else readers.delete(dir)
    }
  }
}

// Like merged trees, keep replaced versions for a grace period; active reads are
// additionally pinned even if they take longer. Only this scope's siblings qualify.
export async function removeStaleCacheDirectories(base: string): Promise<void> {
  const current = resolveCacheDirectory(base)
  const prefix = `${path.basename(base)}.version-`
  const cutoff = Date.now() - REPLACED_TREE_GRACE_MS

  for (const name of await fs.readdir(path.dirname(base))) {
    if (!name.startsWith(prefix)) continue
    const dir = safeJoinUnder(path.dirname(base), name)

    if (dir === current || readers.has(dir)) continue
    const stat = await fs.stat(dir).catch(() => null)

    if (stat && stat.mtimeMs < cutoff) await fs.rm(dir, { recursive: true, force: true })
  }
}

export async function publishCacheDirectory(
  base: string,
  staging: string,
  previous: string,
): Promise<void> {
  const pointer = `${staging}.tmp`

  try {
    await fs.writeFile(pointer, path.basename(staging), 'utf8')
    // Start the grace period on replacement, even for a long-lived previous tree.
    const now = new Date()

    await fs.utimes(previous, now, now).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    })
    // Same-filesystem regular-file replacement also avoids Windows symlink privileges.
    await fs.rename(pointer, `${base}.current`)
  } finally {
    await fs.rm(pointer, { force: true })
  }
}
