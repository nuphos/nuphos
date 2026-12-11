import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { prepareIsolatedAgentHome } from './agent-home.ts'
import { antigravitySettings, applyAntigravityProvider } from './custom-provider-antigravity.ts'
import { checkCustomProvider, customProviderLaunch, saveCustomProvider } from './custom-provider.ts'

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
