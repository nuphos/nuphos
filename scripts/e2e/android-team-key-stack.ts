// Android's TeamKeyFixtureDeviceTest, live: a real backend, with the Desktop app's vault code as the team's
// other devices. Writes the test's arguments to `$E2E_ARTIFACTS/team-key.json`, then waits for the phone's
// request, its approval of a teammate's computer and `$E2E_ARTIFACTS/phone-done`. No encryption is turned on.
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { fingerprint, generateDeviceKey } from '../../apps/desktop/electron/vault/crypto.ts'
import { sealField } from '../../apps/desktop/electron/vault/envelope.ts'
import {
  nextVersion,
  unwrapTeamKey,
  wrapTeamKey,
} from '../../apps/desktop/electron/vault/team-key.ts'

import { artifacts, freePorts, NO_REDIS, signInCode, spawn, stopAll, until } from './processes.ts'
import { initiateReplicaSet, startMongo } from './stack.ts'

type Json = Record<string, any>

const [mongoPort, freePort] = await freePorts(2)
const mongoUri = startMongo(mongoPort!)
const port = process.env.E2E_BACKEND_PORT ?? String(freePort)
const apiUrl = `http://127.0.0.1:${port}`

/** A signed-in person, as the calls they make. */
async function person(name: string) {
  const email = `${name}-${String(Date.now())}@example.com`
  let token = ''
  const call = async (method: string, path: string, body?: object): Promise<Json> => {
    const response = await fetch(apiUrl + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      ...(body && { body: JSON.stringify(body) }),
    })

    if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

    return response.status === 204 ? {} : ((await response.json()) as Json)
  }

  await call('POST', '/auth/email/request-code', { email })
  await until(`${name}'s sign-in code`, async () => signInCode(email))
  token = (await call('POST', '/auth/email/verify-code', { email, code: signInCode(email) })).token
  const me = await call('GET', '/auth/me')

  return { email, token, id: String(me.user?.id ?? me.id), call }
}

/** Their first vault device, which needs nobody's approval, asking for the team key. */
async function computer(who: Awaited<ReturnType<typeof person>>, name: string, teamKey: string) {
  const key = generateDeviceKey()
  const { device } = await who.call('POST', '/vault/devices', {
    name,
    publicKey: key.publicKey.toString('base64'),
  })
  const { recipient } = await who.call('POST', `${teamKey}/recipients`, { deviceId: device.id })

  return { ...key, recipientId: String(recipient.id) }
}

let failed = false

try {
  await until('MongoDB to become primary', async () => initiateReplicaSet(mongoUri))
  spawn('backend', ['bun', 'run', 'src/index.ts'], {
    cwd: resolve(import.meta.dirname, '../../apps/backend'),
    env: {
      NODE_ENV: 'development',
      PORT: port,
      NUPHOS_JWT_SECRET: 'local-e2e-jwt-secret-not-a-production-credential',
      MONGODB_URI: mongoUri,
      MONGODB_DB: 'nuphos_e2e_vault',
      ...NO_REDIS,
      NUPHOS_DEV_EMAIL_OTP_LOG: 'true',
      NUPHOS_LOCAL_STACK: 'true',
      NUPHOS_BACKEND_URL: apiUrl,
    },
  })
  await until('the backend to be ready', async () => (await fetch(`${apiUrl}/health/ready`)).ok)

  const owner = await person('hiro')
  const teamId = String((await owner.call('POST', '/teams', { name: 'Acme' })).team.id)
  const joined = async (name: string, role: string) => {
    const who = await person(name)
    const { invitation } = await owner.call('POST', `/teams/${teamId}/invitations`, {
      inviteeEmail: who.email,
      role,
    })

    await who.call('POST', `/invitations/${String(invitation.id)}/accept`)

    return who
  }
  const phone = await joined('ada', 'ADMINISTRATOR')
  const mate = await joined('kenji', 'EDITOR')
  const path = `/teams/${teamId}/vault/team-key`
  const studio = await computer(owner, 'Studio Mac', path)
  const made = nextVersion(teamId, owner.id, (await owner.call('GET', path)) as never)

  await owner.call('POST', `${path}/versions`, { version: made.version, wraps: made.wraps })

  // What only a holder of this very key reads: the phone opens it to show it holds the key.
  const words = 'opened-on-the-phone'
  const at = { teamId, kind: 'message', recordId: 'team-key-check', field: 'text' } as const

  writeFileSync(
    join(artifacts, 'team-key.json'),
    JSON.stringify({
      port,
      token: phone.token,
      userId: phone.id,
      teamId,
      words,
      sealed: sealField(made.key, made.version, at, words),
    }),
  )
  console.log(`ready: ${join(artifacts, 'team-key.json')}`)

  const recipient = async (id: (r: Json) => boolean) =>
    ((await owner.call('GET', path)).recipients as Json[]).find(id)
  const isPhone = (r: Json) => r.userId === phone.id

  await until('the phone to ask', () => recipient(isPhone), 3_600_000)
  const asked = (await recipient(isPhone))!

  if (asked.state !== 'pending') throw new Error('The phone was approved before anyone did')
  console.log(
    `PASS the phone asks, with fingerprint ${fingerprint(Buffer.from(asked.publicKey, 'base64'))}`,
  )
  // Time for the phone to show that it waits.
  await new Promise((done) => setTimeout(done, 10_000))

  // The administrator's computer gives the phone the copy it opens itself.
  const own = ((await owner.call('GET', path)).versions as Json[])[0]!.wraps.find(
    (w: Json) => w.recipientId === studio.recipientId,
  )
  const key = unwrapTeamKey(own.wrapped, teamId, made.version, studio.privateKey)
  const to = Buffer.from(asked.publicKey, 'base64')

  await owner.call('POST', `${path}/recipients/${String(asked.id)}/approve`, {
    wraps: [{ version: made.version, wrapped: wrapTeamKey(key, teamId, made.version, to) }],
  })
  console.log('PASS the administrator’s computer approves the phone')

  const laptop = await computer(mate, 'Kenji’s MacBook Air', path)
  const wrapped = async () =>
    ((await mate.call('GET', path)).versions as Json[])
      .flatMap((v) => v.wraps as Json[])
      .find((w) => w.recipientId === laptop.recipientId)?.wrapped as string | undefined

  if (await wrapped()) throw new Error('The teammate’s computer had the key before its approval')
  console.log(
    `PASS the teammate’s computer asks, with fingerprint ${fingerprint(laptop.publicKey)}`,
  )
  await until('the phone to approve it', wrapped, 300_000)
  const given = unwrapTeamKey((await wrapped())!, teamId, made.version, laptop.privateKey)

  if (!given.equals(made.key)) throw new Error('The teammate’s computer opened another key')
  console.log('PASS the teammate’s computer opens the key the phone gave it')
  const { teams } = await owner.call('GET', '/teams')

  if (teams[0].encryption.state !== 'off') throw new Error('Encryption was turned on')
  console.log('PASS no encryption was turned on')
  // The phone still reads its page after the last check.
  const ended = join(artifacts, 'phone-done')

  await until(`the phone's test to end (${ended})`, async () => existsSync(ended), 600_000)
} catch (error) {
  failed = true
  console.error('FAIL', error)
}
await stopAll()
process.exit(failed ? 1 : 0)
