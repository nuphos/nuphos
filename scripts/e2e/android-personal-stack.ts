// Real backend for Android's OnboardingPersonalConnectLiveDeviceTest (#5851): a team with a Google
// OAuth client and a first Bot with its private chat. Only Google's consent and code exchange can't
// run here, so a stand-in on `stagePort` stages the grant the callback would have staged. Writes
// `$E2E_ARTIFACTS/personal.json` (the test's arguments; reach both ports with `adb reverse`) and
// keeps the stack up until `$E2E_ARTIFACTS/done` exists.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'

import { inDatabase } from './personal-credential-scenarios.ts'
import { artifacts, freePorts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const stack = await startStack({
  backendStub: {
    preload: resolve(import.meta.dirname, 'cli-release-stub.ts'),
    env: {
      // Google's redirect URI must be https; nothing reaches this host, the device calls the port.
      NUPHOS_PUBLIC_BACKEND_URL: 'https://e2e-backend.invalid',
      // Seals the team's client secret and the PKCE verifier, as on a server with Google set up.
      LINEAR_TOKEN_ENCRYPTION_KEY: Buffer.from('local-e2e-linear-key-not-product').toString('base64'),
    },
  },
})
const api = async (method: string, path: string, body?: object) => {
  const response = await fetch(`${stack.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })

  if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

  return (await response.json()) as Record<string, unknown>
}

// The phone app reads AI features only after its user accepted their terms (AccountApi.AI_CONSENT_VERSION).
await api('PUT', '/auth/ai-consent', { version: '2026-11-23', accepted: true })
// A client Google has never issued: start builds its real authorize URL, which Google refuses.
await api('PUT', `/teams/${stack.teamId}/google-oauth-client`, {
  clientId: 'e2e-fixture-client.apps.googleusercontent.com',
  clientSecret: 'e2e-fixture-not-a-client-secret',
})
const me = (await api('GET', '/auth/me')) as { user?: { id: string }; id?: string }
const userId = me.user?.id ?? me.id ?? ''
const bot = await api('POST', '/agent/bots', {
  teamId: stack.teamId,
  title: "Alex's assistant",
  avatar: '07-ada',
})
const botId = String(bot.sessionId)
const { sessionId: chatId } = await api('POST', '/agent/channels', {
  teamId: stack.teamId,
  title: '',
  group: false,
})

await api('POST', `/agent/conversations/${String(chatId)}/agents`, {
  teamId: stack.teamId,
  sessionId: botId,
})

const LOGIN = 'alex@example.com'
const json = (value: unknown) => JSON.stringify(value)
// The stand-in for Google's consent and code exchange: what stagePersonalCredentialOAuth stages for
// the pending sign-in `start` stored, with the one-time code the callback returns to the app.
const stage = (state: string) => {
  const code = randomBytes(24).toString('base64url')
  const staged = inDatabase(
    stack,
    `const pending = db.collection('personal_credential_oauth_pending')
    const started = await pending.findOneAndDelete({
      _id: process.argv[2], provider: 'gmail', staged: { $exists: false }, expiresAt: { $gt: new Date() },
    })
    if (started) await pending.insertOne({
      _id: started._id, userId: started.userId, provider: 'gmail', codeHash: process.argv[3],
      staged: { providerUserId: 'e2e-gmail', login: process.argv[4], teamId: started.teamId,
        workspaceName: 'E2E', encryptedRefreshToken: null, accessTokenExpiresAt: null },
      expiresAt: new Date(Date.now() + 600000),
    })
    console.log(started ? 'staged' : 'none')`,
    state,
    createHash('sha256').update(code).digest('hex'),
    LOGIN,
  )

  return staged === 'staged' ? { code } : null
}
// What the test checks afterwards: the Bot's selection and the member's saved grants.
const saved = () =>
  JSON.parse(
    inDatabase(
      stack,
      `const conversation = await db.collection('agent_conversations').findOne({ sessionId: process.argv[2] })
      const grants = await db.collection('personal_credentials')
        .find({ userId: process.argv[3] }, { projection: { _id: 0, provider: 1, login: 1, teamId: 1 } }).toArray()
      console.log(JSON.stringify({
        personalCredentialIds: conversation?.credentialAccess?.personalCredentialIds ?? null, grants,
      }))`,
      botId,
      userId,
    ),
  ) as unknown
// Each test starts with Gmail not connected and the Bot's selection as the stack made it.
const reset = () =>
  inDatabase(
    stack,
    `await db.collection('personal_credentials').deleteMany({ userId: process.argv[2] })
    await db.collection('personal_credential_oauth_pending').deleteMany({ userId: process.argv[2] })
    const ids = JSON.parse(process.argv[4])
    await db.collection('agent_conversations').updateOne({ sessionId: process.argv[3] },
      ids ? { $set: { 'credentialAccess.personalCredentialIds': ids } }
        : { $unset: { 'credentialAccess.personalCredentialIds': '' } })`,
    userId,
    botId,
    initial,
  )
const initial = json((saved() as { personalCredentialIds: unknown }).personalCredentialIds)
const [stagePort] = await freePorts(1)

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const answer = (status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(json(body))
  }

  if (url.pathname === '/stage') {
    const staged = stage(url.searchParams.get('state') ?? '')

    return staged ? answer(200, staged) : answer(404, { error: 'no pending sign-in' })
  }
  if (url.pathname === '/saved') return answer(200, saved())
  if (url.pathname === '/reset') {
    reset()

    return answer(200, {})
  }
  answer(404, {})
}).listen(stagePort, '127.0.0.1')
writeFileSync(
  join(artifacts, 'personal.json'),
  json({
    port: new URL(stack.apiUrl).port,
    stagePort: String(stagePort),
    token: stack.token,
    userId,
    teamId: stack.teamId,
    botId,
    chatId: String(chatId),
  }),
)
console.log(`ready: ${join(artifacts, 'personal.json')}`)
await until('the device test to finish', async () => existsSync(join(artifacts, 'done')), 3_600_000)
stopAll()
process.exit(0)
