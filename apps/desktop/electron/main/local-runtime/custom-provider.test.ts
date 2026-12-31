import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { prepareClaudeHome, prepareIsolatedAgentHome } from './agent-home.ts'
import { openabConfigToml, openabEnv } from './config.ts'
import { codexProviderConfig, prepareCodexCatalog } from './custom-provider-codex.ts'
import { checkCustomProvider, saveCustomProvider } from './custom-provider-save.ts'
import {
  customProviderLaunch,
  parseCustomProvider,
  providerAccount,
  readCustomProviders,
} from './custom-provider.ts'
import { withProviderKey, withProviderStatus } from './custom-provider-local.ts'

import type { LocalRuntimeLaunch } from './config.ts'
import type { CustomProviderCheck } from './custom-provider-probe.ts'
import type { KeyStore } from './custom-provider.ts'
import type { AddressInfo } from 'node:net'

function memoryStore(): KeyStore & { items: Map<string, string> } {
  const items = new Map<string, string>()

  return {
    items,
    get: async (account) => items.get(account) ?? null,
    set: async (account, token) => {
      items.set(account, token)
    },
    delete: async (account) => {
      items.delete(account)
    },
  }
}

function tempDir(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'custom-provider-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))

  // An account's directory, `users/<userId>`, which its agents' homes sit in.
  return path.join(root, 'users', 'u1')
}

const gateway = { baseUrl: 'https://gw.example.com/anthropic', models: ['glm-4.6', 'kimi-k2'] }

test('a base URL is HTTPS, or HTTP to this computer, and never carries credentials', () => {
  assert.deepEqual(parseCustomProvider({ ...gateway, models: [' glm-4.6 ', '', 'glm-4.6'] }), {
    baseUrl: gateway.baseUrl,
    models: ['glm-4.6'],
  })
  assert.equal(
    parseCustomProvider({ baseUrl: 'http://localhost:4000' }).baseUrl,
    'http://localhost:4000',
  )
  for (const baseUrl of ['http://gw.example.com', 'https://u:p@gw.example.com', 'gw.example.com'])
    assert.throws(() => parseCustomProvider({ baseUrl }))
  assert.throws(() => parseCustomProvider({ ...gateway, models: ['two words'] }))
})

test('a pasted endpoint URL is read as its base URL, also when already saved', (t) => {
  const dir = tempDir(t)

  for (const endpoint of ['/responses', '/chat/completions', '/responses/'])
    assert.equal(
      parseCustomProvider({ baseUrl: `https://gw.example.com/v1${endpoint}` }).baseUrl,
      'https://gw.example.com/v1',
    )
  for (const baseUrl of [
    'https://gw.example.com/responses-proxy/v1',
    'https://gw.example.com/v1?next=/responses',
    'https://responses',
    'https://chat/completions',
  ])
    assert.equal(parseCustomProvider({ baseUrl }).baseUrl, baseUrl)

  // Saved as it was pasted, before the endpoint was cut off.
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'custom-providers.json'),
    JSON.stringify({ opencode: { baseUrl: `${gateway.baseUrl}/responses`, models: ['m'] } }),
  )
  assert.equal(readCustomProviders(dir).opencode?.baseUrl, gateway.baseUrl)
})

const realFetch = globalThis.fetch

// Only this computer's test server is really asked. The other providers here (gw.example.com)
// answer as one that serves the Responses API: it refuses an empty body before any model runs.
globalThis.fetch = (input, init) =>
  String(input).startsWith('http://127.0.0.1:')
    ? realFetch(input, init)
    : Promise.resolve(new Response('{}', { status: 400 }))

test('Codex refuses a provider that does not serve the Responses API, asked with its key', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const seen: { url?: string; auth?: string; body: string }[] = []
  // A chat-completions-only provider: it serves nothing at `/responses`.
  const server = createServer((req, res) => {
    let body = ''

    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body })
      res.writeHead(req.url === '/v1/chat/completions' ? 400 : 404).end('{"detail":"Not Found"}')
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo

  for (const baseUrl of [`/v1`, `/v1/chat/completions`].map((p) => `http://127.0.0.1:${port}${p}`))
    await assert.rejects(
      saveCustomProvider(store, dir, 'codex', { baseUrl, apiKey: 'sk-gw-secret' }),
      /Codex needs the OpenAI Responses API, which this URL doesn’t serve/u,
    )
  assert.deepEqual(seen, [
    { url: '/v1/responses', auth: 'Bearer sk-gw-secret', body: '{}' },
    { url: '/v1/responses', auth: 'Bearer sk-gw-secret', body: '{}' },
  ])
  assert.equal(store.items.size, 0)
  assert.equal(readCustomProviders(dir).codex, undefined)

  // An edit without a key is asked with the stored one; Claude Code is not asked at all.
  const base = `http://127.0.0.1:${port}`

  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'custom-providers.json'),
    JSON.stringify({ codex: { baseUrl: `${base}/gw`, models: [] } }),
  )
  await store.set(providerAccount(dir, 'codex'), 'sk-gw')
  await assert.rejects(
    saveCustomProvider(store, dir, 'codex', { baseUrl: `${base}/v1` }),
    /Responses API/u,
  )
  assert.equal(seen.at(-1)?.auth, 'Bearer sk-gw')
  await saveCustomProvider(store, dir, 'claude-code', {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'sk-claude',
  })
  assert.equal(seen.length, 3)
})

test('Test connection sends each CLI’s one request and says what it found', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const seen: { method?: string; url?: string; key?: string }[] = []
  const server = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, key: req.headers['x-api-key'] as string })
    if (req.headers.authorization !== 'Bearer sk-good') return res.writeHead(401).end()
    if (req.url === '/v1/models')
      return res.writeHead(200).end('{"data":[{"id":"model-a"},{"id":"model-c"}]}')
    res.writeHead(req.url === '/gw/responses' ? 400 : 404).end()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`
  const host = `127.0.0.1:${port}`
  const drop = (check: CustomProviderCheck) => {
    const { ms, ...rest } = check as CustomProviderCheck & { ms?: number }

    assert.ok((ms ?? 0) >= 0)

    return rest
  }

  // Claude Code lists its models: two given, one answered.
  assert.deepEqual(
    drop(
      await checkCustomProvider(store, 'u1', 'claude-code', {
        baseUrl: base,
        apiKey: 'sk-good',
        models: ['model-a', 'model-b'],
      }),
    ),
    { host, reached: true, models: { answered: 1, total: 2 } },
  )
  assert.deepEqual(seen.at(-1), { method: 'GET', url: '/v1/models', key: 'sk-good' })
  // Codex: the Responses API, the key turned down, the wrong path.
  assert.deepEqual(
    drop(
      await checkCustomProvider(store, 'u1', 'codex', { baseUrl: `${base}/gw`, apiKey: 'sk-good' }),
    ),
    { host, reached: true },
  )
  assert.deepEqual(
    drop(
      await checkCustomProvider(store, 'u1', 'codex', { baseUrl: `${base}/gw`, apiKey: 'sk-bad' }),
    ),
    {
      host,
      reached: true,
      failure: { reason: 'key', request: 'POST /responses → 401 Unauthorized' },
    },
  )
  // The stored key stands in for an empty field, on the server it was saved for.
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'custom-providers.json'),
    JSON.stringify({ codex: { baseUrl: `${base}/gw`, models: [] } }),
  )
  await store.set(providerAccount(dir, 'codex'), 'sk-good')
  assert.deepEqual(drop(await checkCustomProvider(store, dir, 'codex', { baseUrl: base })), {
    host,
    reached: true,
    failure: { reason: 'api', request: 'POST /responses → 404 Not Found' },
  })
  await assert.rejects(
    checkCustomProvider(store, 'u1', 'claude-code', { baseUrl: base }),
    /Enter the API key/u,
  )
  // Another port is another server.
  await assert.rejects(
    checkCustomProvider(store, dir, 'codex', { baseUrl: `http://127.0.0.1:1/v1` }),
    /"code":"custom_provider_key_required"/u,
  )
  server.close()
  assert.deepEqual(
    await checkCustomProvider(store, 'u1', 'codex', {
      baseUrl: `http://127.0.0.1:1/v1`,
      apiKey: 'sk-good',
    }),
    { host: '127.0.0.1:1', reached: false },
  )
})

test('Test connection follows a redirect within the host and reports one to another', async (t) => {
  const elsewhere: string[] = []
  const other = createServer((req, res) => {
    elsewhere.push(req.url ?? '')
    res.writeHead(200).end('{"data":[]}')
  })
  const seen: string[] = []
  // `/302/away/…` points to the other server, `/302/here/…` to this one's `/final/…`.
  const server = createServer((req, res) => {
    const [, status, to, ...rest] = (req.url ?? '').split('/')

    seen.push(`${req.method} ${req.url}`)
    if (status === 'final') return res.writeHead(200).end('{"data":[{"id":"model-a"}]}')
    const location = to === 'here' ? `/final/${rest.join('/')}` : `${target}/v1`

    res.writeHead(Number(status), { location }).end()
  })

  for (const one of [other, server])
    await new Promise<void>((resolve) => one.listen(0, '127.0.0.1', resolve))
  const target = `http://localhost:${(other.address() as AddressInfo).port}`

  t.after(() => {
    delete process.env.NUPHOS_E2E_AZURE_ORIGIN
    server.close()
    other.close()
  })
  const { port } = server.address() as AddressInfo
  const azure = { type: 'azure', baseUrl: 'https://acme-openai.openai.azure.com' }
  const cases = [
    ['claude-code', 'GET', '/v1/models'],
    ['codex', 'POST', '/responses'],
    ['opencode', 'GET', '/models'],
    ['antigravity', 'GET', '/v1beta/models'],
    ['codex', 'GET', '/openai/models?api-version=2024-10-21', azure],
  ] as const

  for (const [provider, method, route, resource] of cases)
    for (const answer of ['302 Found', '307 Temporary Redirect']) {
      const status = answer.slice(0, 3)
      const ask = (to: string) => {
        const baseUrl = `http://127.0.0.1:${port}/${status}/${to}`

        process.env.NUPHOS_E2E_AZURE_ORIGIN = baseUrl

        return checkCustomProvider(memoryStore(), 'u1', provider, {
          baseUrl,
          ...resource,
          apiKey: 'sk-good',
          models: ['model-a'],
        })
      }
      const away = await ask('away')

      assert.ok(away.reached)
      assert.deepEqual(away.failure, {
        reason: 'redirect',
        request: `${method} ${route} → ${answer} → ${target}`,
      })
      const here = await ask('here')

      assert.ok(here.reached)
      assert.equal(here.failure, undefined)
      assert.equal(seen.at(-1), `${status === '307' ? method : 'GET'} /final${route}`)
    }
  assert.deepEqual(elsewhere, [])

  // Codex is checked again when it is saved.
  await assert.rejects(
    saveCustomProvider(memoryStore(), tempDir(t), 'codex', {
      baseUrl: `http://127.0.0.1:${port}/302/away`,
      apiKey: 'sk-good',
      models: [],
    }),
    /redirects to another address/u,
  )
})

test('a redirect stays with one server: its host, its port, and https once there', async (t) => {
  const locations: Record<string, string> = {}
  const asked: string[] = []

  t.mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url)
    const location = locations[url]

    return location
      ? new Response(null, { status: 301, headers: { location } })
      : new Response('{"data":[]}')
  })
  const check = async (from: string, to: string) => {
    asked.length = 0
    locations[`${from}/v1/models`] = to
    const found = await checkCustomProvider(memoryStore(), 'u1', 'claude-code', {
      baseUrl: from,
      apiKey: 'sk-good',
      models: ['model-a'],
    })

    return [found.reached && found.failure?.reason, asked.length]
  }

  assert.deepEqual(await check('http://localhost', 'https://localhost/v1/models'), [undefined, 2])
  assert.deepEqual(await check('https://a.example', 'http://a.example/v1/models'), ['redirect', 1])
  assert.deepEqual(await check('https://b.example', 'https://b.example:8443/'), ['redirect', 1])
  assert.deepEqual(await check('https://c.example', 'https://api.c.example/'), ['redirect', 1])
  // One that never ends is given up on, and is no success.
  assert.deepEqual(await check('https://d.example', '/v1/models'), ['api', 6])
})

test('Codex on Azure tests the resource with its own header, against the stand-in origin', async (t) => {
  const seen: { url?: string; key?: string; bearer?: string }[] = []
  const server = createServer((req, res) => {
    seen.push({
      url: req.url,
      key: req.headers['api-key'] as string,
      bearer: req.headers.authorization,
    })
    res.writeHead(req.headers['api-key'] === 'sk-good' ? 200 : 401).end('{"data":[]}')
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  process.env.NUPHOS_E2E_AZURE_ORIGIN = `http://127.0.0.1:${port}`
  t.after(() => {
    delete process.env.NUPHOS_E2E_AZURE_ORIGIN
    server.close()
  })
  const check = await checkCustomProvider(memoryStore(), 'u1', 'codex', {
    type: 'azure',
    baseUrl: 'https://acme-openai.openai.azure.com',
    apiKey: 'sk-good',
    models: ['gpt-4o-prod'],
  })

  assert.equal(check.reached, true)
  assert.equal(check.failure, undefined)
  assert.deepEqual(seen, [
    { url: '/openai/models?api-version=2024-10-21', key: 'sk-good', bearer: undefined },
  ])
})

test('the key goes only to the credential store, and an edit without one keeps it', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()

  await assert.rejects(saveCustomProvider(store, dir, 'codex', gateway), /API key/u)
  await saveCustomProvider(store, dir, 'codex', { ...gateway, apiKey: 'sk-gw-secret' })
  await saveCustomProvider(store, dir, 'codex', { ...gateway, models: ['kimi-k2'] })

  assert.equal(store.items.get('u1:codex'), 'sk-gw-secret')
  assert.doesNotMatch(readFileSync(path.join(dir, 'custom-providers.json'), 'utf8'), /sk-gw/u)
  assert.deepEqual(readCustomProviders(dir).codex?.models, ['kimi-k2'])
  assert.deepEqual(await customProviderLaunch(store, 'codex', path.join(dir, 'codex-home')), {
    models: ['kimi-k2'],
    env: { NUPHOS_CODEX_PROVIDER_KEY: 'sk-gw-secret' },
  })

  await saveCustomProvider(store, dir, 'codex', null)
  assert.equal(store.items.size, 0)
  assert.equal(await customProviderLaunch(store, 'codex', path.join(dir, 'codex-home')), undefined)
})

test('without a credential store nothing is saved', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()

  store.set = () => Promise.reject(new Error('the keychain is used only by the packaged app'))
  await assert.rejects(
    saveCustomProvider(store, dir, 'claude-code', { ...gateway, apiKey: 'sk-gw' }),
    /secure credential store/u,
  )
  assert.deepEqual(readCustomProviders(dir), {})
})

test('Claude Code gets the gateway and its models in its own settings, not the key', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const workspace = path.join(dir, 'workspace')

  // An API-key sign-in would send that Anthropic key to the gateway too.
  prepareClaudeHome(dir, workspace)
  writeFileSync(
    path.join(dir, 'claude-home', 'settings.json'),
    JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-old' } }),
  )
  await saveCustomProvider(store, dir, 'claude-code', { ...gateway, apiKey: 'sk-gw' })
  const home = prepareClaudeHome(dir, workspace) ?? ''
  const settings = JSON.parse(readFileSync(path.join(home, 'settings.json'), 'utf8')) as Record<
    string,
    unknown
  >

  assert.deepEqual(settings.env, { ANTHROPIC_BASE_URL: gateway.baseUrl })
  assert.deepEqual(settings.availableModels, gateway.models)
  assert.equal(settings.model, 'glm-4.6')
  assert.equal(
    (await customProviderLaunch(store, 'claude-code', home))?.env.ANTHROPIC_AUTH_TOKEN,
    'sk-gw',
  )

  // An added agent keeps a directory of its own and never picks the provider up.
  const added = path.join(dir, 'instances', 'i1')
  const addedHome = prepareIsolatedAgentHome('claude-code', added, workspace) ?? ''

  assert.doesNotMatch(readFileSync(path.join(addedHome, 'settings.json'), 'utf8'), /gw\.example/u)
  assert.equal(await customProviderLaunch(store, 'claude-code', addedHome), undefined)
})

test('Codex gets its own provider entry at the top of config.toml, replaced in place', () => {
  const base = 'notify = ["x"]\n\n[plugins."p"]\nenabled = true\n'
  const once = codexProviderConfig(base, gateway)

  assert.equal(
    once,
    [
      '# Nuphos custom provider (begin)',
      'model_provider = "nuphos-custom"',
      'model = "glm-4.6"',
      'model_providers.nuphos-custom = { name = "Custom provider", base_url = "https://gw.example.com/anthropic", env_key = "NUPHOS_CODEX_PROVIDER_KEY" }',
      '# Nuphos custom provider (end)',
      base,
    ].join('\n'),
  )
  assert.equal(codexProviderConfig(once, gateway), once)
  assert.equal(codexProviderConfig(once, undefined), base)
  // Azure's v1 API, no api-version; named Azure, Codex sends Azure's headers.
  const azure = codexProviderConfig(base, {
    type: 'azure',
    baseUrl: 'https://acme-openai.openai.azure.com',
    models: ['gpt-4o-prod'],
  })

  assert.match(azure, /model = "gpt-4o-prod"/u)
  assert.match(
    azure,
    /\{ name = "Azure", base_url = "https:\/\/acme-openai\.openai\.azure\.com\/openai\/v1", /u,
  )
  assert.doesNotMatch(azure, /api-version/u)
})

test(
  'Codex gets a catalog of every custom model, copied from its own CLI, or runs the first alone',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = tempDir(t)
    const home = path.join(dir, 'codex-home')
    const config = path.join(home, 'config.toml')
    const catalog = path.join(home, 'nuphos-models.json')
    const cli = path.join(dir, 'codex')
    const own = { slug: 'gpt-x', display_name: 'GPT-X', shell_type: 'shell', priority: 9 }

    mkdirSync(home, { recursive: true })
    writeFileSync(
      cli,
      `#!/bin/sh\n[ "$1 $2" = "debug models" ] && echo '${JSON.stringify({ models: [own] })}'\n`,
      { mode: 0o755 },
    )
    await prepareCodexCatalog(home, cli, process.env, gateway)

    const models = (JSON.parse(readFileSync(catalog, 'utf8')) as { models: (typeof own)[] }).models

    assert.deepEqual(
      models.map((model) => [model.slug, model.display_name, model.shell_type, model.priority]),
      [
        ['glm-4.6', 'glm-4.6', 'shell', 0],
        ['kimi-k2', 'kimi-k2', 'shell', 1],
      ],
    )
    assert.match(readFileSync(config, 'utf8'), /^model = "glm-4\.6"$/mu)
    assert.ok(
      readFileSync(config, 'utf8').includes(`model_catalog_json = ${JSON.stringify(catalog)}`),
    )

    // A CLI that cannot print its catalog, or a single model, leaves Codex its first model alone.
    writeFileSync(cli, '#!/bin/sh\nexit 2\n', { mode: 0o755 })
    await prepareCodexCatalog(home, cli, process.env, gateway)
    assert.equal(existsSync(catalog), false)
    assert.doesNotMatch(readFileSync(config, 'utf8'), /model_catalog_json/u)
    assert.match(readFileSync(config, 'utf8'), /^model = "glm-4\.6"$/mu)
  },
)

test('openab passes the key on by name, so its config file never holds it', () => {
  const adapter = { entry: '/b/a.js', bridge: '/b/bridge.mjs', version: 'v' }
  const launch: LocalRuntimeLaunch = {
    provider: 'claude-code',
    bundle: { root: '/b', openab: '/b/openab', adapters: { 'claude-code': adapter } },
    adapter,
    nodeExecPath: '/node',
    cliPath: '/claude',
    agentHome: '/u/claude-home',
    workspace: '/u/workspace',
    openabHome: '/u/openab-home',
    port: 1,
    authKey: 'k',
    env: { HOME: '/home/me' },
    secretEnv: { ANTHROPIC_AUTH_TOKEN: 'sk-gw-secret' },
  }
  const toml = openabConfigToml(launch)

  assert.match(toml, /^inherit_env = \["ANTHROPIC_AUTH_TOKEN"\]$/mu)
  assert.doesNotMatch(toml, /sk-gw-secret/u)
  assert.equal(openabEnv(launch).ANTHROPIC_AUTH_TOKEN, 'sk-gw-secret')
})

test('a saved provider stands in for the sign-in, and its key reaches only openab', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const home = path.join(dir, 'codex-home')
  const signedOut = { installed: true as const, path: '/bin/codex', loggedIn: false }
  const probe = withProviderStatus(() => Promise.resolve(signedOut), store)
  const started: (Record<string, string> | undefined)[] = []
  const process = withProviderKey(
    {
      start: (options) => {
        started.push(options.secretEnv)

        return Promise.resolve({ port: 1, authKey: 'k', controlKey: 'c' })
      },
      stop: () => Promise.resolve(),
      onExit: () => () => {},
    },
    store,
  )
  const options = { provider: 'codex' as const, agentHome: home } as Parameters<
    typeof process.start
  >[0]

  mkdirSync(home, { recursive: true })

  assert.deepEqual(await probe('codex', {}, home), signedOut)
  await process.start(options)
  await saveCustomProvider(store, dir, 'codex', { ...gateway, apiKey: 'sk-gw' })
  assert.deepEqual(await probe('codex', {}, home), {
    ...signedOut,
    loggedIn: true,
    customProvider: 'gw.example.com',
  })
  await process.start(options)
  assert.deepEqual(started, [undefined, { NUPHOS_CODEX_PROVIDER_KEY: 'sk-gw' }])
})

test('a key the store will not delete keeps the provider listed; a key already gone does not', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const remove = store.delete

  await saveCustomProvider(store, dir, 'codex', { ...gateway, apiKey: 'sk-gw' })
  store.delete = () => Promise.reject(new Error('User canceled the operation.'))
  await assert.rejects(saveCustomProvider(store, dir, 'codex', null), /canceled/u)
  assert.ok(readCustomProviders(dir).codex)
  assert.equal(store.items.get('u1:codex'), 'sk-gw')

  // The store resolves a delete of a missing item, as `deletePassword` resolves false.
  store.delete = remove
  store.items.clear()
  await saveCustomProvider(store, dir, 'codex', null)
  assert.deepEqual(readCustomProviders(dir), {})
})

test('a key that cannot be read signs the agent out and keeps it from starting', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const home = path.join(dir, 'claude-home')
  const cli = { installed: true as const, path: '/bin/claude', loggedIn: true }
  const probe = withProviderStatus(() => Promise.resolve(cli), store)
  let started = 0
  const process = withProviderKey(
    {
      start: () => {
        started += 1

        return Promise.resolve({ port: 1, authKey: 'k', controlKey: 'c' })
      },
      stop: () => Promise.resolve(),
      onExit: () => () => {},
    },
    store,
  )
  const options = { provider: 'claude-code' as const, agentHome: home } as Parameters<
    typeof process.start
  >[0]

  await saveCustomProvider(store, dir, 'claude-code', { ...gateway, apiKey: 'sk-gw' })
  for (const unreadable of [
    () => Promise.reject(new Error('The keychain is locked.')),
    () => Promise.resolve(null),
  ]) {
    store.get = unreadable
    assert.deepEqual(await probe('claude-code', {}, home), {
      ...cli,
      loggedIn: false,
      customProvider: 'gw.example.com',
    })
    await assert.rejects(process.start(options))
  }
  assert.equal(started, 0)
})

test('a stored key never goes to another server than the one it was saved for', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const claude = { baseUrl: 'https://gw.example/v1', models: [] }

  await saveCustomProvider(store, dir, 'claude-code', { ...claude, apiKey: 'sk-gw' })
  for (const baseUrl of ['https://other.example/v1', 'https://gw.example:8443/v1'])
    await assert.rejects(
      saveCustomProvider(store, dir, 'claude-code', { ...claude, baseUrl }),
      /"code":"custom_provider_key_required"/u,
    )
  assert.equal(readCustomProviders(dir)['claude-code']?.baseUrl, claude.baseUrl)
  // Another path on that server keeps it.
  await saveCustomProvider(store, dir, 'claude-code', { baseUrl: 'https://gw.example/v2' })
  assert.equal(readCustomProviders(dir)['claude-code']?.baseUrl, 'https://gw.example/v2')
  assert.equal(await store.get(providerAccount(dir, 'claude-code')), 'sk-gw')

  // OpenCode's gateway on this computer needs no key, so the old server's is deleted.
  const models = ['llama3']

  await saveCustomProvider(store, dir, 'opencode', { ...claude, models, apiKey: 'sk-open' })
  await saveCustomProvider(store, dir, 'opencode', { baseUrl: 'http://127.0.0.1:4000/v1', models })
  assert.equal(await store.get(providerAccount(dir, 'opencode')), null)
  assert.equal(
    (await customProviderLaunch(store, 'opencode', path.join(dir, 'home')))?.env[
      'NUPHOS_OPENCODE_PROVIDER_KEY'
    ],
    undefined,
  )
})

test('a provider that cannot be written leaves no key for the one saved before it', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()

  await saveCustomProvider(store, dir, 'claude-code', { ...gateway, apiKey: 'sk-old' })
  const { set } = store

  // The key is stored, then the file it goes with turns out not to be writable.
  store.set = async (account, key) => {
    await set(account, key)
    rmSync(path.join(dir, 'custom-providers.json'))
    mkdirSync(path.join(dir, 'custom-providers.json'))
  }
  await assert.rejects(
    saveCustomProvider(store, dir, 'claude-code', {
      baseUrl: 'https://other.example/v1',
      models: [],
      apiKey: 'sk-new',
    }),
    /EISDIR/u,
  )
  assert.equal(store.items.size, 0)
})

test('two saves at once leave one server with its own key', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const { set } = store
  const save = (name: string) =>
    saveCustomProvider(store, dir, 'claude-code', {
      baseUrl: `https://${name}.example/v1`,
      models: [],
      apiKey: `sk-${name}`,
    })

  // The first save's store answers last.
  store.set = async (account, key) => {
    await set(account, key)
    await new Promise((resolve) => setTimeout(resolve, key === 'sk-a' ? 20 : 0))
  }
  await Promise.all([save('a'), save('b')])
  assert.equal(readCustomProviders(dir)['claude-code']?.baseUrl, 'https://b.example/v1')
  assert.equal(store.items.get('u1:claude-code'), 'sk-b')
})

test('moving to a server that needs no key fails while the old key cannot be deleted', async (t) => {
  const dir = tempDir(t)
  const store = memoryStore()
  const local = { baseUrl: 'http://127.0.0.1:4000/v1', models: ['llama3'] }
  const locked = () => Promise.reject(new Error('The keychain is locked.'))

  await saveCustomProvider(store, dir, 'opencode', { ...gateway, apiKey: 'sk-open' })
  store.get = locked
  store.delete = locked
  await assert.rejects(saveCustomProvider(store, dir, 'opencode', local), /locked/u)
  assert.equal(readCustomProviders(dir).opencode?.baseUrl, gateway.baseUrl)

  // With none saved before it, a computer without a credential store can still use one.
  const other = tempDir(t)

  await saveCustomProvider(store, other, 'opencode', local)
  assert.equal(readCustomProviders(other).opencode?.baseUrl, local.baseUrl)

  // And change it later.
  const moved = { ...local, baseUrl: 'http://127.0.0.1:5000/v1' }

  await saveCustomProvider(store, other, 'opencode', moved)
  assert.equal(readCustomProviders(other).opencode?.baseUrl, moved.baseUrl)
})

test('a base URL is at most as long as the backend passes on', () => {
  const url = (length: number) => 'https://gw.example/'.padEnd(length, 'a')

  assert.equal(parseCustomProvider({ baseUrl: url(4096) }).baseUrl, url(4096))
  assert.throws(() => parseCustomProvider({ baseUrl: url(4097) }), /base URL/u)
})
