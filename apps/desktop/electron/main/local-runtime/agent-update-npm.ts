// What an agent CLI update asks npm and its registry (agent-update-request.ts).
//
// Runtime imports stay free of Electron so this loads under plain `node --test`.

import { execFile } from 'node:child_process'

import { newerRelease } from '../auto-update.ts'

const UPDATE_TIMEOUT_MS = 10 * 60_000
const LATEST_TIMEOUT_MS = 10_000
/** How old a release must be before it installs by itself. */
const COOLDOWN_MS = 7 * 24 * 60 * 60_000
/** A package's full registry entry is megabytes: read it a few times a day, not at every check. */
const AGED_CACHE_MS = 6 * 60 * 60_000
const AGED_TIMEOUT_MS = 60_000

/**
 * Installs the newest `pkg` into `prefix`, or the newest in `range`, holding the install lock a
 * computer's own install and update hold (box-instabox-client.ts), so the two never install side by
 * side. Names reach the shell as arguments, never as script text.
 */
export function npmUpdate(
  prefix: string,
  pkg: string,
  env: NodeJS.ProcessEnv,
  range = 'latest',
): Promise<void> {
  const script = [
    'if command -v flock >/dev/null; then exec 9>"$HOME/.nuphos-install.lock" && flock 9; fi',
    // npm in the shell's place, holding the lock: a timeout stops the install and frees it at once.
    'exec npm install -g --prefix "$1" "$2@$3"',
  ].join('\n')

  return new Promise((resolve, reject) => {
    execFile(
      '/bin/sh',
      ['-c', script, 'sh', prefix, pkg, range],
      { env, timeout: UPDATE_TIMEOUT_MS },
      (error, _stdout, stderr) => {
        if (!error) return resolve()
        const lines = stderr
          .split('\n')
          .filter((line) => line.trim() && !/^npm error\s*$|complete log of this run/u.test(line))

        reject(new Error(lines.slice(0, 3).join('\n') || error.message))
      },
    )
  })
}

/** The newest release of `pkg` in the npm registry, or null when it cannot be read. */
export async function npmLatest(pkg: string): Promise<string | null> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${pkg}/latest`, {
      signal: AbortSignal.timeout(LATEST_TIMEOUT_MS),
    })
    const body = response.ok ? ((await response.json()) as { version?: unknown }) : {}

    return typeof body.version === 'string' ? body.version : null
  } catch {
    return null
  }
}

type Packument = {
  'dist-tags': { latest: string }
  versions: Record<string, { deprecated?: string }>
  time: Record<string, string>
}

const aged = new Map<string, { at: number; version: string }>()

/**
 * The newest release of `pkg`, no further than `latest`, that was published 7 days ago or more;
 * null when there is none or the registry cannot be read.
 */
export async function npmAged(pkg: string): Promise<string | null> {
  const cached = aged.get(pkg)

  if (cached && Date.now() - cached.at < AGED_CACHE_MS) return cached.version
  try {
    const response = await fetch(`https://registry.npmjs.org/${pkg}`, {
      signal: AbortSignal.timeout(AGED_TIMEOUT_MS),
    })

    if (!response.ok) return null
    const { 'dist-tags': tags, versions, time } = (await response.json()) as Packument
    let newest: string | null = null

    for (const [version, { deprecated }] of Object.entries(versions)) {
      if (deprecated || !/^\d+\.\d+\.\d+$/u.test(version) || newerRelease(version, tags.latest))
        continue
      // False too for a date the registry does not give or that does not parse.
      const old = Date.parse(time[version] ?? '') <= Date.now() - COOLDOWN_MS

      if (old && (!newest || newerRelease(version, newest))) newest = version
    }
    if (newest) aged.set(pkg, { at: Date.now(), version: newest })

    return newest
  } catch {
    return null
  }
}
