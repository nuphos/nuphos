import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, mock, test } from 'node:test'

import * as yaml from 'js-yaml'

// What authAIConsent / authSetAIConsent answer the onboarding consent screen:
// only consent to the notice this build shows lets the tour start.

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-ai-consent-'))
const desktopFile = path.join(dir, 'desktop.yaml')
const API = 'https://a.example.test'
const USER = { id: 'u1', name: 'Richard Hendricks', email: 'richard@example.com', username: 'rh' }

process.env.NUPHOS_CLI_CONFIG = path.join(dir, 'cli.yaml')
process.env.NUPHOS_API_URL = API

let answer: () => Response = () => new Response(null, { status: 500 })
const requests: { url: string; init: RequestInit }[] = []

mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
  requests.push({ url, init })

  return Promise.resolve(answer())
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const { AI_CONSENT_VERSION, readAIConsent, saveAIConsent } = await import('./ai-consent.ts')
const { authSession } = await import('../auth-session.ts')

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), {
    status: code,
    headers: { 'content-type': 'application/json' },
  })

function signedIn(token: string | undefined) {
  fs.writeFileSync(
    desktopFile,
    yaml.dump({ api: API, ...(token && { token }), user: USER.name, userInfo: USER }),
  )
  if (token) authSession.use(API, token, USER.id)
}

beforeEach(() => {
  requests.length = 0
  signedIn('tok-pied-piper')
})

const header = (name: string) =>
  (requests.at(-1)?.init.headers as Record<string, string> | undefined)?.[name]

test('consent to the notice this build shows counts, and is asked for that notice', async () => {
  answer = () => json({ version: AI_CONSENT_VERSION, accepted: true })

  assert.deepEqual(await readAIConsent(), { version: AI_CONSENT_VERSION, accepted: true })
  assert.equal(requests.at(-1)?.url, `${API}/auth/ai-consent`)
  assert.equal(requests.at(-1)?.init.method, 'GET')
  assert.equal(header('x-nuphos-ai-consent-version'), AI_CONSENT_VERSION)
  assert.equal(header('authorization'), 'Bearer tok-pied-piper')
})

test('consent to an older notice does not count, so the notice shows again', async () => {
  answer = () => json({ version: '2025-01-01', accepted: true })

  assert.equal((await readAIConsent()).accepted, false)
})

test('agreeing saves consent to the notice this build shows', async () => {
  answer = () => json({ version: AI_CONSENT_VERSION, accepted: true })

  assert.equal((await saveAIConsent(true)).accepted, true)
  assert.equal(requests.at(-1)?.init.method, 'PUT')
  assert.deepEqual(JSON.parse(String(requests.at(-1)?.init.body)), {
    version: AI_CONSENT_VERSION,
    accepted: true,
  })
})

test('a failed or malformed answer is an error, never consent', async () => {
  answer = () => json({ accepted: true })
  await assert.rejects(readAIConsent(), /Malformed AI consent response/)

  answer = () => json({ error: 'nope' }, 500)
  await assert.rejects(readAIConsent())
})

test('signed out, nothing is sent', async () => {
  signedIn(undefined)

  await assert.rejects(readAIConsent(), /Please sign in again/)
  assert.equal(requests.length, 0)
})
