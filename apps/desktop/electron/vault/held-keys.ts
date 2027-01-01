// The team keys this app holds while it runs (nuphos/nuphos#7148).

import { signedIn } from '../account-request.ts'

import { teamKeys } from './team.ts'

const keys = new Map<string, Promise<Map<number, Buffer>>>()
const watched = new WeakSet<AbortSignal>()

function load(teamId: string) {
  const loading = teamKeys(teamId)

  keys.set(teamId, loading)
  loading.catch(() => {
    if (keys.get(teamId) === loading) keys.delete(teamId)
  })

  return loading
}

/** The next use reads the team key again: this app just made a version, and seals under it. */
export function forgetKeys(teamId: string) {
  keys.delete(teamId)
}

/** The team key's versions, kept until a sign-out or account switch; a newer version refetches once. */
export async function keysFor(teamId: string, version?: number) {
  const { signal } = await signedIn()

  if (!watched.has(signal)) {
    watched.add(signal)
    signal.addEventListener('abort', () => keys.clear(), { once: true })
  }
  const held = await (keys.get(teamId) ?? load(teamId))

  return version === undefined || held.has(version) ? held : load(teamId)
}
