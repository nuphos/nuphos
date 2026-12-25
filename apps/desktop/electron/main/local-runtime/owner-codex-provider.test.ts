import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { credentialsLeft, deleteAgentCredentials } from './agent-credentials.ts'
import { prepareAgentHome } from './agent-home.ts'
import { applyCodexProvider } from './custom-provider-codex.ts'
import { withHostProvider } from './host-provider.ts'
import {
  applyOwnerCodexProvider,
  ownerCodexProvider,
  ownerCodexProviderConfig,
} from './owner-codex-provider.ts'
import { withOwnerGateway } from './owner-gateway.ts'

import type { LocalRuntimeControllerDeps } from './controller-types.ts'

/** What a third-party gateway's setup guide has the user write in ~/.codex/config.toml. */
const TERMINAL = `model = "gpt-5.2"
model_provider = "relay"
approval_policy = "never"

[mcp_servers.personal]
command = "personal-mcp"

[model_providers.relay]
name = "Relay"
base_url = "https://relay.example.com/v1"
wire_api = "responses"
env_key = "RELAY_API_KEY"
http_headers = { "X-Team" = "a" }

[profiles.work]
model = "o3"
`

test('only the selected provider, its table and the model are read from the terminal config.toml', () => {
  const provider = ownerCodexProvider(TERMINAL)

  assert.deepEqual(provider, {
    root: ['model = "gpt-5.2"', 'model_provider = "relay"'],
    table: [
      '[model_providers.relay]',
      'name = "Relay"',
      'base_url = "https://relay.example.com/v1"',
      'wire_api = "responses"',
      'env_key = "RELAY_API_KEY"',
      'http_headers = { "X-Team" = "a" }',
    ],
    envKey: 'RELAY_API_KEY',
  })
})

test('a built-in provider, a missing table, a table without base_url or an inline table take nothing', () => {
  for (const contents of [
    '',
    'model = "gpt-5"\n',
    'model_provider = "openai"\n[model_providers.openai]\nbase_url = "https://x/v1"\n',
    'model_provider = "relay"\n',
    'model_provider = "relay"\n[model_providers.relay]\nname = "Relay"\n',
    'model_provider = "relay"\nmodel_providers.relay = { base_url = "https://x/v1" }\n',
  ])
    assert.equal(ownerCodexProvider(contents), undefined, contents)
})

test('the provider table keeps its own subtables and stops at the next other table', () => {
  const provider = ownerCodexProvider(
    [
      'model_provider = "relay"',
      '[model_providers.relay]',
      'base_url = "https://x/v1"',
      '[model_providers.relay.http_headers]',
      '"X-Team" = "a"',
      '[model_providers.relay.env_http_headers]',
      '"X-Key" = "RELAY_HEADER"',
      '[model_providers.other]',
      'base_url = "https://other/v1"',
      '[mcp_servers.personal]',
      'command = "personal-mcp"',
    ].join('\n'),
  )

  // env_http_headers names variables that are not passed to Codex, so it is left out.
  assert.deepEqual(provider?.table, [
    '[model_providers.relay]',
    'base_url = "https://x/v1"',
    '[model_providers.relay.http_headers]',
    '"X-Team" = "a"',
  ])
})

test('env_http_headers is left out as an inline table or a dotted key too', () => {
  for (const line of [
    'env_http_headers = { "X-Key" = "RELAY_HEADER" }',
    'env_http_headers."X-Key" = "RELAY_HEADER"',
  ])
    assert.deepEqual(
      ownerCodexProvider(
        `model_provider = "relay"\n[model_providers.relay]\nbase_url = "https://x/v1"\n${line}\nhttp_headers = { "X-Team" = "a" }\n`,
      )?.table,
      ['[model_providers.relay]', 'base_url = "https://x/v1"', 'http_headers = { "X-Team" = "a" }'],
      line,
    )
})

test('single-quoted literal strings are read like basic strings', () => {
  const provider = ownerCodexProvider(
    "model_provider = 'my.relay'\n[model_providers.'my.relay']\nbase_url = 'https://x/v1'\nenv_key = 'RELAY_API_KEY'\n",
  )

  assert.deepEqual(provider, {
    root: ["model_provider = 'my.relay'"],
    table: [
      "[model_providers.'my.relay']",
      "base_url = 'https://x/v1'",
      "env_key = 'RELAY_API_KEY'",
    ],
    envKey: 'RELAY_API_KEY',
  })
})

test('a provider that reads its key from auth.json has no env_key, and a quoted table id is found', () => {
  const provider = ownerCodexProvider(
    'model_provider = "my.relay"\n\n[model_providers."my.relay"]\nbase_url = "https://x/v1"\nrequires_openai_auth = true\n\n',
  )

  assert.deepEqual(provider?.table, [
    '[model_providers."my.relay"]',
    'base_url = "https://x/v1"',
    'requires_openai_auth = true',
  ])
  assert.equal(provider?.envKey, undefined)
})

test('the provider is written as root keys first and its table last, and replaced in place', () => {
  const provider = ownerCodexProvider(TERMINAL)
  const own = 'notify = ["x"]\n\n[plugins."p"]\nenabled = true\n'
  const once = ownerCodexProviderConfig(own, provider)

  assert.ok(once.startsWith('# Terminal model provider (begin)\nmodel = "gpt-5.2"\n'))
  assert.ok(once.indexOf('notify = ["x"]') < once.indexOf('[plugins."p"]'))
  assert.ok(once.indexOf('[plugins."p"]') < once.indexOf('[model_providers.relay]'))
  assert.equal(ownerCodexProviderConfig(once, provider), once)
  assert.doesNotMatch(once, /mcp_servers|profiles|approval_policy/u)
  assert.equal(ownerCodexProviderConfig(once, undefined), `${own.trimEnd()}\n\n`)
})

test('a provider saved in Nuphos replaces the terminal one, so config.toml has one model_provider', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-codex-'))

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = path.join(dir, 'config.toml')

  writeFileSync(config, ownerCodexProviderConfig('', ownerCodexProvider(TERMINAL)))
  applyCodexProvider(config, { baseUrl: 'https://saved.example.com/v1', models: [] })
  const contents = readFileSync(config, 'utf8')

  assert.equal(contents.match(/^model_provider =/gmu)?.length, 1)
  assert.doesNotMatch(contents, /relay/u)
})

/** A terminal ~/.codex with `config`, a Nuphos user dir, and deps recording what each start gets. */
function setup(t: { after: (fn: () => void) => void }, config: string, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-codex-home-'))
  const owner = { HOME: dir, ...env }
  const started: (Record<string, string> | undefined)[] = []
  const base = {
    probeCli: async () => ({ installed: true as const, path: '/bin/codex', loggedIn: false }),
    createProcess: () => ({
      start: async (o: { secretEnv?: Record<string, string> }) => void started.push(o.secretEnv),
      stop: async () => {},
      onExit: () => {},
    }),
  } as unknown as LocalRuntimeControllerDeps
  const deps = withOwnerGateway(base, owner)

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.codex'))
  writeFileSync(path.join(dir, '.codex', 'config.toml'), config)
  const userDir = path.join(dir, 'user')
  const prepare = (shareLogin = true) =>
    prepareAgentHome('codex', userDir, path.join(dir, 'ws'), owner, shareLogin) as string
  const home = prepare()
  const start = () =>
    deps.createProcess().start({ provider: 'codex', agentHome: home, env: owner } as never)
  const probe = () => deps.probeCli('codex', owner, home)

  return { dir, home, started, start, probe, prepare }
}

test('the computer’s own Codex starts with the terminal’s provider and the key its env_key names', async (t) => {
  const f = setup(t, TERMINAL, { RELAY_API_KEY: 'sk-relay', OTHER_SECRET: 'no' })
  const config = readFileSync(path.join(f.home, 'config.toml'), 'utf8')

  assert.match(config, /model_provider = "relay"/u)
  assert.match(config, /base_url = "https:\/\/relay.example.com\/v1"/u)
  assert.doesNotMatch(config, /sk-relay|mcp_servers/u)
  await f.start()
  assert.deepEqual(f.started[0], { RELAY_API_KEY: 'sk-relay' })
  const on = await f.probe()

  assert.ok(on.installed)
  assert.equal(on.loggedIn, true)
})

test('without its key set, the terminal provider does not count as a sign-in', async (t) => {
  const f = setup(t, TERMINAL)

  await f.start()
  assert.equal(f.started[0], undefined)
  const off = await f.probe()

  assert.ok(off.installed)
  assert.equal(off.loggedIn, false)
})

test('a Box and a terminal without a custom provider take nothing', async (t) => {
  const box = setup(t, TERMINAL, { RELAY_API_KEY: 'sk-relay' })

  assert.doesNotMatch(readFileSync(path.join(box.prepare(false), 'config.toml'), 'utf8'), /relay/u)

  const plain = setup(t, 'model = "gpt-5"\n', { RELAY_API_KEY: 'sk-relay' })

  await plain.start()
  assert.equal(plain.started[0], undefined)
})

test('on Desktop, an OPENAI_API_KEY the terminal provider names as its env_key is passed', async (t) => {
  const terminal = TERMINAL.replace('RELAY_API_KEY', 'OPENAI_API_KEY')
  const f = setup(t, terminal, { OPENAI_API_KEY: 'sk-relay' })

  assert.match(readFileSync(path.join(f.home, 'config.toml'), 'utf8'), /model_provider = "relay"/u)
  await f.start()
  assert.deepEqual(f.started[0], { OPENAI_API_KEY: 'sk-relay' })
})

test('the key follows the provider imported into the agent home, not a second read of the terminal', async (t) => {
  const f = setup(t, TERMINAL, { RELAY_API_KEY: 'sk-relay', OTHER_KEY: 'sk-other' })

  // The terminal changes after the home was prepared: the home still uses RELAY_API_KEY.
  writeFileSync(
    path.join(f.dir, '.codex', 'config.toml'),
    TERMINAL.replace('RELAY_API_KEY', 'OTHER_KEY'),
  )
  await f.start()
  assert.deepEqual(f.started[0], { RELAY_API_KEY: 'sk-relay' })
})

test('with a host provider for `nuphos agent`, its endpoint replaces the terminal one and only its key is passed', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-codex-host-'))
  const owner = { HOME: dir, RELAY_API_KEY: 'sk-relay', OPENAI_API_KEY: 'sk-host' }
  const started: (Record<string, string> | undefined)[] = []
  const base = {
    probeCli: async () => ({ installed: true as const, path: '/bin/codex', loggedIn: false }),
    prepareAgentHome,
    createProcess: () => ({
      start: async (o: { secretEnv?: Record<string, string> }) => void started.push(o.secretEnv),
      stop: async () => {},
      onExit: () => {},
    }),
  } as unknown as LocalRuntimeControllerDeps
  const deps = withHostProvider(owner, withOwnerGateway(base, owner), () => {})

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, '.codex'))
  writeFileSync(path.join(dir, '.codex', 'config.toml'), TERMINAL)
  const home = deps.prepareAgentHome('codex', path.join(dir, 'user'), path.join(dir, 'ws'), owner)!
  const config = readFileSync(path.join(home, 'config.toml'), 'utf8')

  assert.equal(config.match(/^model_provider =/gmu)?.length, 1)
  assert.doesNotMatch(config, /relay/u)
  await deps.createProcess().start({ provider: 'codex', agentHome: home, env: owner } as never)
  // Only the host's key, under the name its provider reads; never the terminal provider's.
  assert.deepEqual(Object.values(started[0] ?? {}), ['sk-host'])
})

test('a provider removed from the terminal config.toml is dropped at the next start', (t) => {
  const f = setup(t, TERMINAL, { RELAY_API_KEY: 'sk-relay' })

  writeFileSync(path.join(f.dir, '.codex', 'config.toml'), 'model = "gpt-5"\n')
  assert.doesNotMatch(readFileSync(path.join(f.prepare(), 'config.toml'), 'utf8'), /relay/u)
})

test('signing Codex out in Nuphos drops the terminal provider, and the next start does not take it again', async (t) => {
  const f = setup(t, TERMINAL, { RELAY_API_KEY: 'sk-relay' })
  const session = path.join(f.home, '.nuphos', 'session-homes', 's1')

  mkdirSync(session, { recursive: true })
  writeFileSync(path.join(session, 'config.toml'), readFileSync(path.join(f.home, 'config.toml')))
  const on = await f.probe()

  assert.ok(on.installed)
  assert.equal(on.loggedIn, true)

  deleteAgentCredentials('codex', f.home)
  for (const at of [f.home, session])
    assert.doesNotMatch(readFileSync(path.join(at, 'config.toml'), 'utf8'), /relay/u)
  const deps = { probeCli: f.probe, userEnv: async () => ({}) } as never

  assert.equal(await credentialsLeft('codex', f.home, deps), undefined)
  assert.doesNotMatch(readFileSync(path.join(f.prepare(), 'config.toml'), 'utf8'), /relay/u)
  await f.start()
  assert.equal(f.started[0], undefined)
})

test('the terminal catalog is imported with its path resolved against the terminal home, once', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-codex-catalog-'))

  try {
    const ownerHome = path.join(dir, 'terminal')
    const home = path.join(dir, 'nuphos')

    mkdirSync(ownerHome)
    mkdirSync(home)
    writeFileSync(
      path.join(ownerHome, 'config.toml'),
      TERMINAL.replace('approval_policy', 'model_catalog_json = "models.json"\napproval_policy'),
    )
    applyOwnerCodexProvider(home, ownerHome, true)
    const config = path.join(home, 'config.toml')
    const imported = readFileSync(config, 'utf8')

    assert.ok(
      imported.includes(
        `model_catalog_json = ${JSON.stringify(path.join(ownerHome, 'models.json'))}`,
      ),
    )
    // Applying again keeps a single key.
    applyOwnerCodexProvider(home, ownerHome, true)
    assert.equal(readFileSync(config, 'utf8').match(/model_catalog_json/gu)?.length, 1)

    // A line the user added by hand outside the markers is not written a second time.
    const manual = 'model_catalog_json = "/mine/models.json"\n'

    writeFileSync(config, manual)
    applyOwnerCodexProvider(home, ownerHome, true)
    assert.equal(readFileSync(config, 'utf8').match(/model_catalog_json/gu)?.length, 1)
    assert.ok(readFileSync(config, 'utf8').includes('/mine/models.json'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a home-relative or escaped terminal catalog path is imported as Codex reads it', () => {
  const ownerHome = path.join(tmpdir(), 'terminal-codex')
  const catalogLine = (value: string) =>
    ownerCodexProvider(
      TERMINAL.replace('approval_policy', `model_catalog_json = ${value}\napproval_policy`),
      ownerHome,
    )?.root.find((line) => line.startsWith('model_catalog_json'))

  // Codex expands `~` itself, so the line is kept as written instead of joined to the Codex home.
  assert.equal(catalogLine('"~/.codex/models.json"'), 'model_catalog_json = "~/.codex/models.json"')
  assert.equal(catalogLine("'~\\models.json'"), "model_catalog_json = '~\\models.json'")
  // A basic string's escapes are decoded before the path is resolved against the terminal home.
  assert.equal(
    catalogLine('"catalogs\\\\models.json"'),
    `model_catalog_json = ${JSON.stringify(path.resolve(ownerHome, 'catalogs\\models.json'))}`,
  )
  // A value that cannot be read is dropped rather than copied with a path that would not resolve.
  assert.equal(catalogLine('"broken\\q"'), undefined)
  // An `=` in a trailing comment is not taken for the value.
  assert.equal(
    catalogLine(`"models.json" # was = 'old.json'`),
    `model_catalog_json = ${JSON.stringify(path.resolve(ownerHome, 'models.json'))}`,
  )
  // An escaped backslash before `U` is not read as a `\U` escape.
  assert.equal(
    catalogLine('"cat\\\\Uabcdef01\\\\models.json"'),
    `model_catalog_json = ${JSON.stringify(path.resolve(ownerHome, 'cat\\Uabcdef01\\models.json'))}`,
  )
})
