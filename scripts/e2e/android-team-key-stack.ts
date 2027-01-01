// The backend and other devices for Android's live TeamKeyFixtureDeviceTest, with the Desktop app's vault code.
// `$E2E_ARTIFACTS/team-key.json` holds the test's arguments. Encryption goes on in this throwaway database only.
// Create `$E2E_ARTIFACTS/phone-done` when the test ends.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { fingerprint, generateDeviceKey } from '../../apps/desktop/electron/vault/crypto.ts'
import { openField, sealField } from '../../apps/desktop/electron/vault/envelope.ts'
import { unwrapTeamKey, wrapTeamKey } from '../../apps/desktop/electron/vault/team-key.ts'
import { holderOf, linkOf } from '../../apps/desktop/electron/vault/team-proof.ts'

import { artifacts, freePorts, NO_REDIS, signInCode, spawn, stopAll, until } from './processes.ts'
import { sealedComputer } from './sealed-computer.ts'
import { initiateReplicaSet, startMongo } from './stack.ts'

type Json = Record<string, any>

const POST = 'The studio is booked for Friday.'
const REPLY = 'Thanks, I will bring the drafts.'
const ASK = 'Draft the launch note.'
const ANSWER = 'The launch note is ready.'
const DATABASE = 'nuphos_e2e_vault'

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

/** How many documents of the whole database hold any of these words. */
function documentsWith(words: string[]): number {
  const script = `
    import { MongoClient } from 'mongodb'
    const [uri, name, ...words] = process.argv.slice(1)
    const client = await new MongoClient(uri).connect()
    let found = 0
    let read = 0
    for (const { name: collection } of await client.db(name).listCollections().toArray())
      for await (const one of client.db(name).collection(collection).find()) {
        read++
        if (words.some((word) => JSON.stringify(one).includes(word))) found++
      }
    await client.close()
    if (read === 0) throw new Error('The database is empty')
    console.log(found)`

  return Number(
    execFileSync('bun', ['-e', script, mongoUri, DATABASE, ...words], {
      cwd: resolve(import.meta.dirname, '../../apps/backend'),
      timeout: 30_000,
    }).toString(),
  )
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
      MONGODB_DB: DATABASE,
      ...NO_REDIS,
      NUPHOS_DEV_EMAIL_OTP_LOG: 'true',
      NUPHOS_LOCAL_STACK: 'true',
      NUPHOS_TEAM_ENCRYPTION_ENABLED: 'true',
      NUPHOS_BACKEND_URL: apiUrl,
    },
  })
  // A busy CI Mac needs more than the usual minute to start it.
  await until(
    'the backend to be ready',
    async () => (await fetch(`${apiUrl}/health/ready`)).ok,
    180_000,
  )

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
  const made = { version: 1, key: randomBytes(32) }

  // As an app before nuphos/nuphos#7143 makes it: the phone's app approves with a fingerprint.
  await owner.call('POST', `${path}/versions`, {
    version: 1,
    wraps: [
      {
        recipientId: studio.recipientId,
        wrapped: wrapTeamKey(made.key, teamId, 1, studio.publicKey),
      },
    ],
  })

  const chat = String(
    (await owner.call('POST', '/agent/channels', { teamId, title: 'Launch' })).sessionId,
  )

  await owner.call('POST', `/agent/conversations/${chat}/participants`, {
    teamId,
    userIds: [phone.id],
  })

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
      chat,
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

  // Encryption goes on only with a linked version, which the administrator's computer makes.
  const next = { version: 2, key: randomBytes(32) }
  const keys = new Map([made, next].map(({ version: n, key: one }) => [n, one]))

  await owner.call('POST', `${path}/versions`, {
    version: 2,
    link: linkOf(keys, teamId),
    wraps: ((await owner.call('GET', path)).recipients as Json[]).map((one) => {
      const to = Buffer.from(one.publicKey as string, 'base64')

      return {
        recipientId: one.id,
        wrapped: wrapTeamKey(next.key, teamId, 2, to),
        holder: holderOf(keys, teamId, to),
      }
    }),
  })
  console.log(`PASS version ${String(next.version)} is linked`)
  const keyOf = (version: number) => (version === next.version ? next.key : made.key)

  // The phone's user has a computer that already holds the key, for the turn the phone sends last.
  const { key: held, version } = next
  const macBook = await sealedComputer(phone, { apiUrl, teamId, key: held, version }, ANSWER)

  await owner.call('POST', `/teams/${teamId}/encryption`)
  console.log('PASS this test team is end-to-end encrypted')

  // The administrator's computer posts what its Desktop app would, and opens what the phone answers.
  const inChat = { teamId, kind: 'message', recordId: chat, field: 'text' } as const
  const posts = `/agent/conversations/${chat}`

  await owner.call('POST', `${posts}/channel-messages`, {
    teamId,
    text: sealField(next.key, next.version, inChat, POST),
  })
  const text = (messages: Json[]) =>
    messages.flatMap((m) => m.parts as Json[]).find((part) => part.type === 'text')?.text as
      string | undefined
  const answer = async () =>
    text(
      ((await owner.call('GET', `${posts}?teamId=${teamId}`)).messages as Json[]).filter(
        (m) => m.metadata?.sender?.id === phone.id,
      ),
    )

  await until('the phone to answer', answer, 300_000)
  const opened = openField(keyOf, inChat, (await answer())!)

  if (opened !== REPLY) throw new Error('The computer opened something else')
  console.log('PASS the administrator’s computer opens the phone’s answer')

  // The phone then starts a Task on its user's computer. What the backend stored opens with the key.
  const task = async () => {
    const { conversations } = await phone.call('GET', `/agent/conversations?teamId=${teamId}`)
    const recordId = (conversations as Json[]).find((one) => one.sessionId !== chat)
      ?.sessionId as string

    if (!recordId) return
    const { messages } = await phone.call(
      'GET',
      `/agent/conversations/${recordId}?teamId=${teamId}`,
    )
    const of = (role: string) => text((messages as Json[]).filter((m) => m.role === role))

    const said = of('assistant')

    return said ? { at: { ...inChat, recordId }, asked: of('user')!, said } : undefined
  }

  await until('the computer to answer the phone’s Task', task, 300_000)
  const turn = (await task())!

  if (!macBook.asked.includes(ASK)) throw new Error('The computer’s agent was asked something else')
  if (openField(keyOf, turn.at, turn.asked) !== ASK) throw new Error('Another turn is stored')
  if (openField(keyOf, turn.at, turn.said) !== ANSWER) throw new Error('Another reply is stored')
  console.log(
    'PASS the phone’s turn is stored sealed, reaches the computer’s agent, and so is the reply',
  )
  const holding = documentsWith([POST, REPLY, ASK, ANSWER])

  if (holding !== 0) throw new Error(`${String(holding)} documents hold the words`)
  console.log('PASS no document in the database holds the words of the posts or the turn')
  // The phone still reads its page after the last check.
  const ended = join(artifacts, 'phone-done')

  await until(`the phone's test to end (${ended})`, async () => existsSync(ended), 600_000)
  macBook.stop()
} catch (error) {
  failed = true
  console.error('FAIL', error)
}
await stopAll()
process.exit(failed ? 1 : 0)
