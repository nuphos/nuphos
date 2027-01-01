// The backend and other devices for the phones' live tests, with the Desktop app's vault code.
// `$E2E_ARTIFACTS/team-key.json` holds their arguments. Write the code the phone shows to
// `phone-code` there, and create `phone-done` when the test ends.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { generateDeviceKey } from '../../apps/desktop/electron/vault/crypto.ts'
import { openField, sealField } from '../../apps/desktop/electron/vault/envelope.ts'
import {
  deviceCode,
  SECRET_BYTES,
  secretIn,
  unwrapTeamKey,
  wrapTeamKey,
} from '../../apps/desktop/electron/vault/team-key.ts'
import {
  confirmOf,
  confirms,
  holderOf,
  linkOf,
} from '../../apps/desktop/electron/vault/team-proof.ts'

import { documentsWith } from './documents-with.ts'
import { artifacts, freePorts, NO_REDIS, spawn, stopAll, until } from './processes.ts'
import { sealedComputer } from './sealed-computer.ts'
import { initiateReplicaSet, startMongo } from './stack.ts'
import { computer, person } from './vault-people.ts'
import type { Json } from './vault-people.ts'

const POST = 'The studio is booked for Friday.'
const REPLY = 'Thanks, I will bring the drafts.'
const ASK = 'Draft the launch note.'
const ANSWER = 'The launch note is ready.'
const DATABASE = 'nuphos_e2e_vault'

const [mongoPort, freePort] = await freePorts(2)
const mongoUri = startMongo(mongoPort!)
const port = process.env.E2E_BACKEND_PORT ?? String(freePort)
const apiUrl = `http://127.0.0.1:${port}`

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

  const owner = await person(apiUrl, 'hiro')
  const teamId = String((await owner.call('POST', '/teams', { name: 'Acme' })).team.id)
  const joined = async (name: string, role: string) => {
    const who = await person(apiUrl, name)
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
  const first = new Map([[made.version, made.key]])

  await owner.call('POST', `${path}/versions`, {
    version: 1,
    link: linkOf(first, teamId),
    wraps: [
      {
        recipientId: studio.recipientId,
        wrapped: wrapTeamKey(made.key, teamId, 1, studio.publicKey),
        holder: holderOf(first, teamId, studio.publicKey),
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
  // The teammate's computer, whose code the phone's person types to approve it.
  const mateKey = generateDeviceKey()
  const mateSecret = randomBytes(SECRET_BYTES)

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
      laptopCode: deviceCode(mateKey.publicKey, mateSecret),
    }),
  )
  console.log(`ready: ${join(artifacts, 'team-key.json')}`)

  const recipient = async (id: (r: Json) => boolean) =>
    ((await owner.call('GET', path)).recipients as Json[]).find(id)
  const isPhone = (r: Json) => r.userId === phone.id

  await until('the phone to ask', () => recipient(isPhone), 3_600_000)
  const asked = (await recipient(isPhone))!

  if (asked.state !== 'pending') throw new Error('The phone was approved before anyone did')
  const shown = join(artifacts, 'phone-code')

  await until(`the code the phone shows (${shown})`, async () => existsSync(shown), 300_000)
  const code = readFileSync(shown, 'utf8').trim()
  const to = Buffer.from(asked.publicKey, 'base64')
  const secret = secretIn(code, to)

  if (!secret) throw new Error(`${code} is not the code of the phone that asked`)
  console.log(`PASS the phone asks, with its code ${code}`)
  // Time for the phone to show that it waits.
  await new Promise((done) => setTimeout(done, 10_000))

  // The administrator's computer gives the phone the copy it opens itself.
  const own = ((await owner.call('GET', path)).versions as Json[])[0]!.wraps.find(
    (w: Json) => w.recipientId === studio.recipientId,
  )
  const key = unwrapTeamKey(own.wrapped, teamId, made.version, studio.privateKey)
  const own1 = new Map([[made.version, key]])

  await owner.call('POST', `${path}/recipients/${String(asked.id)}/approve`, {
    wraps: [{ version: made.version, wrapped: wrapTeamKey(key, teamId, made.version, to) }],
    proofs: {
      holder: holderOf(own1, teamId, to),
      confirm: confirmOf(own1, teamId, to, secret),
    },
  })
  console.log('PASS the administrator’s computer approves the phone')

  const laptop = await computer(mate, 'Kenji’s MacBook Air', path, mateKey)
  const wrapped = async () =>
    ((await mate.call('GET', path)).versions as Json[])
      .flatMap((v) => v.wraps as Json[])
      .find((w) => w.recipientId === laptop.recipientId)?.wrapped as string | undefined

  if (await wrapped()) throw new Error('The teammate’s computer had the key before its approval')
  console.log('PASS the teammate’s computer asks')
  await until('the phone to approve it', wrapped, 300_000)
  const given = unwrapTeamKey((await wrapped())!, teamId, made.version, laptop.privateKey)

  if (!given.equals(made.key)) throw new Error('The teammate’s computer opened another key')
  const { link, recipients } = await mate.call('GET', path)
  const mine = (recipients as Json[]).find((r) => r.id === laptop.recipientId)!
  const device = { publicKey: laptop.publicKey, secret: mateSecret }

  if (!confirms(first, teamId, link, device, mine.confirm)) {
    throw new Error('The approval does not answer the teammate’s code')
  }
  console.log('PASS the teammate’s computer opens the key the phone gave it, for its code')

  // The administrator's computer then makes the next version, which the phone follows by itself.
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
  const holding = documentsWith(mongoUri, DATABASE, [POST, REPLY, ASK, ANSWER])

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
