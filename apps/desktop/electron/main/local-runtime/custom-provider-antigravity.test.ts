import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { prepareIsolatedAgentHome } from './agent-home.ts'
import { antigravitySettings, applyAntigravityProvider } from './custom-provider-antigravity.ts'
import { checkCustomProvider, saveCustomProvider } from './custom-provider-save.ts'
import { customProviderLaunch, parseCustomProvider, providerAccount } from './custom-provider.ts'

import type { KeyStore } from './custom-provider.ts'
import type { AddressInfo } from 'node:net'

function memoryStore(): KeyStore {
  const items = new Map<string, string>()

  return {
    get: async (account) => items.get(account) ?? null,
    set: async (account, key) => void items.set(account, key),
    delete: async (account) => items.delete(account),
  }
}

function tempDir(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'custom-provider-antigravity-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))

  return path.join(root, 'users', 'u1')
}

test('the switch to the Gemini API is set and removed, and every other setting stays', (t) => {
  const home = tempDir(t)
  const file = antigravitySettings(home)
  const read = () => JSON.parse(readFileSync(file, 'utf8')) as unknown

  // Signed in with Google and nothing saved: no file is written.
  applyAntigravityProvider(home, false)
  assert.equal(existsSync(file), false)
  applyAntigravityProvider(home, true)
  assert.deepEqual(read(), { modelProvider: 'gemini' })
  writeFileSync(file, JSON.stringify({ theme: 'dark', modelProvider: 'gemini' }))
  applyAntigravityProvider(home, false)
  assert.deepEqual(read(), { theme: 'dark' })
  applyAntigravityProvider(home, true)
  assert.deepEqual(read(), { theme: 'dark', modelProvider: 'gemini' })

  // A file that is not plain JSON is left alone.
  writeFileSync(file, '{ // edited by hand')
  applyAntigravityProvider(home, true)
  assert.equal(readFileSync(file, 'utf8'), '{ // edited by hand')
})

test('a saved provider switches the home, and its key and URL reach agy only by environment', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const gateway = { baseUrl: 'https://gw.example.com/gemini', models: [] }

  mkdirSync(dir, { recursive: true })
  await saveCustomProvider(store, dir, 'antigravity', { ...gateway, apiKey: 'gm-secret' })
  const home = prepareIsolatedAgentHome('antigravity', dir, dir) ?? ''

  assert.deepEqual(JSON.parse(readFileSync(antigravitySettings(home), 'utf8')), {
    modelProvider: 'gemini',
  })
  assert.deepEqual(await customProviderLaunch(store, 'antigravity', home), {
    models: [],
    env: { GEMINI_API_KEY: 'gm-secret', GOOGLE_GEMINI_BASE_URL: 'https://gw.example.com/gemini' },
  })
  for (const file of [antigravitySettings(home), path.join(dir, 'custom-providers.json')])
    assert.doesNotMatch(readFileSync(file, 'utf8'), /gm-secret/u)

  // Removing it signs the agent back in with Google.
  await saveCustomProvider(store, dir, 'antigravity', null)
  prepareIsolatedAgentHome('antigravity', dir, dir)
  assert.deepEqual(JSON.parse(readFileSync(antigravitySettings(home), 'utf8')), {})
  assert.equal(await customProviderLaunch(store, 'antigravity', home), undefined)
})

test('Test connection lists the Gemini API models with the key in its own header', async (t) => {
  const seen: { url?: string; key?: string; auth?: string }[] = []
  // The Gemini API, or a gateway serving it: a wrong key is a 400 API_KEY_INVALID.
  const server = createServer((req, res) => {
    seen.push({
      url: req.url,
      key: req.headers['x-goog-api-key'] as string,
      auth: req.headers.authorization,
    })
    if (req.url !== '/gemini/v1beta/models') return res.writeHead(404).end()
    res.writeHead(req.headers['x-goog-api-key'] === 'gm-good' ? 200 : 400).end('{"models":[]}')
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const host = `127.0.0.1:${port}`
  const check = (baseUrl: string, apiKey: string) =>
    checkCustomProvider(memoryStore(), 'u1', 'antigravity', { baseUrl, apiKey }).then((found) => ({
      ...found,
      ms: undefined,
    }))

  assert.deepEqual(await check(`http://${host}/gemini/`, 'gm-good'), {
    host,
    reached: true,
    ms: undefined,
  })
  assert.deepEqual(seen, [{ url: '/gemini/v1beta/models', key: 'gm-good', auth: undefined }])
  assert.deepEqual(await check(`http://${host}/gemini`, 'gm-bad'), {
    host,
    reached: true,
    ms: undefined,
    failure: { reason: 'key', request: 'GET /v1beta/models → 400 Bad Request' },
  })
  assert.deepEqual(await check(`http://${host}`, 'gm-good'), {
    host,
    reached: true,
    ms: undefined,
    failure: { reason: 'api', request: 'GET /v1beta/models → 404 Not Found' },
  })
})

test('a Google Cloud project is named by its ID and a location, and only for Antigravity', () => {
  const cloud = { type: 'google-cloud', project: ' my-project ' }

  assert.deepEqual(parseCustomProvider(cloud, 'antigravity'), {
    baseUrl: 'https://aiplatform.googleapis.com',
    models: [],
    type: 'google-cloud',
    project: 'my-project',
    location: 'global',
  })
  for (const [location, host] of [
    ['global', 'aiplatform.googleapis.com'],
    ['us', 'aiplatform.us.rep.googleapis.com'],
    ['eu', 'aiplatform.eu.rep.googleapis.com'],
    ['us-central1', 'us-central1-aiplatform.googleapis.com'],
  ])
    assert.equal(
      parseCustomProvider({ ...cloud, location }, 'antigravity').baseUrl,
      `https://${host}`,
    )
  for (const project of ['', 'My-Project', 'abc', 'my-project-', 'a'.repeat(31)])
    assert.throws(() => parseCustomProvider({ ...cloud, project }, 'antigravity'), /project ID/u)
  assert.throws(
    () => parseCustomProvider({ ...cloud, location: 'us central1' }, 'antigravity'),
    /location/u,
  )
  assert.throws(() => parseCustomProvider(cloud, 'codex'))
})

test('Google Cloud runs on this computer’s gcloud sign-in, with no key and no switch', async (t) => {
  const dir = tempDir(t)
  const gcloud = path.join(path.dirname(dir), 'gcloud')
  const adc = path.join(gcloud, 'application_default_credentials.json')
  const store = memoryStore()
  const before = process.env.CLOUDSDK_CONFIG
  const cloud = { type: 'google-cloud', project: 'my-project', location: 'us-central1' }

  process.env.CLOUDSDK_CONFIG = gcloud
  t.after(() => {
    if (before === undefined) delete process.env.CLOUDSDK_CONFIG
    else process.env.CLOUDSDK_CONFIG = before
  })
  mkdirSync(dir, { recursive: true })

  // Not signed in to gcloud: nothing is saved, and Save says what to run.
  await assert.rejects(
    saveCustomProvider(store, dir, 'antigravity', cloud),
    /gcloud auth application-default login/u,
  )
  assert.equal(existsSync(path.join(dir, 'custom-providers.json')), false)

  // A Gemini API key saved before is dropped, and the home loses the switch to the Gemini API.
  await saveCustomProvider(store, dir, 'antigravity', {
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: 'gm-secret',
  })
  const home = prepareIsolatedAgentHome('antigravity', dir, dir) ?? ''

  mkdirSync(gcloud, { recursive: true })
  writeFileSync(adc, '{}')
  await saveCustomProvider(store, dir, 'antigravity', cloud)
  prepareIsolatedAgentHome('antigravity', dir, dir)
  assert.deepEqual(JSON.parse(readFileSync(antigravitySettings(home), 'utf8')), {})
  assert.equal(await store.get(providerAccount(dir, 'antigravity')), null)
  assert.deepEqual(await customProviderLaunch(store, 'antigravity', home), {
    models: [],
    env: {
      AGY_ADC_AUTH: 'true',
      GOOGLE_CLOUD_PROJECT: 'my-project',
      GOOGLE_CLOUD_LOCATION: 'us-central1',
      GOOGLE_APPLICATION_CREDENTIALS: adc,
    },
  })

  // Nothing to test without a key; the agent's own sign-in is the test.
  await assert.rejects(checkCustomProvider(store, dir, 'antigravity', cloud), /no key to test/u)

  // Signed out of gcloud later: the agent does not start signed out of its project.
  rmSync(adc)
  await assert.rejects(
    customProviderLaunch(store, 'antigravity', home),
    /gcloud auth application-default login/u,
  )
})
