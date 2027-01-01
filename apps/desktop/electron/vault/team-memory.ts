// What this device remembers of a team key, kept next to its private key (nuphos/nuphos#7143):
// the version it accepted last, and while it waits for an approval, the secret in the code it shows.

import { randomBytes } from 'node:crypto'

import { SECRET_BYTES } from './team-key.ts'
import { acceptedOf, confirms, continues } from './team-proof.ts'
import { fail, loadDevice, saveDevice } from './vault.ts'

import type { Accepted, Confirm, TeamKeys } from './team-proof.ts'

export type TeamMemory = {
  accepted?: Accepted
  /** A version this device is making, until the backend's answer says it exists. */
  made?: Accepted
  secret?: string
}
type Own = { deviceId: string; publicKey: Buffer; teams?: Record<string, TeamMemory> }

let writing: Promise<unknown> = Promise.resolve()

/** Changes what `deviceId` remembers of a team. One at a time: every team shares one record. */
export function remember(
  deviceId: string,
  teamId: string,
  change: (now: TeamMemory) => TeamMemory,
): Promise<TeamMemory> {
  const write = writing.then(async () => {
    const device = await loadDevice()

    if (device?.deviceId !== deviceId) throw fail('This device is no longer in your vault.')
    const now = device.teams?.[teamId] ?? {}
    const next = change(now)

    if (next !== now) await saveDevice({ ...device, teams: { ...device.teams, [teamId]: next } })

    return next
  })

  writing = write.catch(() => undefined)

  return write
}

/** The secret in this device's code, made when it first shows one. */
export async function ownSecret(deviceId: string, teamId: string): Promise<Buffer> {
  const { secret } = await remember(deviceId, teamId, (now) =>
    now.secret ? now : { ...now, secret: randomBytes(SECRET_BYTES).toString('base64') },
  )

  return Buffer.from(secret ?? '', 'base64')
}

/**
 * Takes the keys this device opened, or throws: they continue from what it accepted or made, or
 * they come with the answer to its own code. It then remembers them instead.
 */
export async function accept(
  teamId: string,
  own: Own,
  keys: TeamKeys,
  link: string | null,
  confirm: Confirm | undefined,
): Promise<void> {
  const was = own.teams?.[teamId] ?? {}

  if (!link)
    throw fail(
      'The team key needs a new version first. An administrator makes it in Settings → Encryption.',
    )
  const secret = was.secret && Buffer.from(was.secret, 'base64')
  const right =
    [was.accepted, was.made].some((from) => from && continues(keys, teamId, link, from)) ||
    (secret && confirm && confirms(keys, teamId, link, { ...own, secret }, confirm))

  if (right) {
    const accepted = acceptedOf(keys)

    // Another read may have gone further meanwhile: that one stays.
    if (was.secret || was.made || was.accepted?.hash !== accepted.hash)
      await remember(own.deviceId, teamId, (now) =>
        now.accepted?.hash === was.accepted?.hash ? { accepted } : now,
      )

    return
  }
  // A code is answered once. Asking again shows a new one.
  if (confirm && was.secret)
    await remember(own.deviceId, teamId, ({ secret: shown, ...now }) =>
      shown === was.secret ? now : { ...now, secret: shown },
    )
  throw fail('This device could not check the team key it was given. Request access again.')
}
