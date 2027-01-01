import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { deleteAgentCredentials } from './agent-credentials.ts'
import {
  claudeHomeSettings,
  prepareAgentHome,
  prepareClaudeHome,
  prepareCodexHome,
  prepareIsolatedAgentHome,
} from './agent-home.ts'
import { linkOwnerFile } from './owner-file-link.ts'
import { OWNER_LOGIN_OFF } from './owner-login.ts'
import { homeLogin, prepareShimHome } from './providers.ts'

const CUA_CACHE = path.join('plugins', 'cache', 'openai-bundled', 'unified-computer-use')
const CUA_CLIENT = path.join(
  'computer-use',
  'Codex Computer Use.app',
  'Contents',
  'SharedSupport',
  'SkyComputerUseClient.app',
  'Contents',
  'MacOS',
  'SkyComputerUseClient',
)

function codexFixture(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-home-'))

  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const owner = path.join(dir, 'owner')

  mkdirSync(owner)
  writeFileSync(path.join(owner, 'auth.json'), '{}')

  return { dir, owner, env: { CODEX_HOME: owner } }
}

test('Codex’s home loads the App’s Computer Use plugin, so its turn-end hook runs', (t) => {
  const f = codexFixture(t)

  mkdirSync(path.join(f.owner, CUA_CACHE, '26.930'), { recursive: true })
  writeFileSync(path.join(f.owner, 'config.toml'), '[mcp_servers.private]\n')
  const home = prepareCodexHome(f.dir, f.env)

  assert.equal(home, path.join(f.dir, 'codex-home'))
  assert.equal(readlinkSync(path.join(home, 'auth.json')), path.join(f.owner, 'auth.json'))
  assert.ok(existsSync(path.join(home, CUA_CACHE, '26.930')))
  const config = readFileSync(path.join(home, 'config.toml'), 'utf8')

  assert.match(config, /^\[plugins\."unified-computer-use@openai-bundled"\]\nenabled = true$/mu)
  assert.doesNotMatch(config, /private/u)
  // Codex edits config.toml itself; a relaunch keeps those edits and adds nothing.
  writeFileSync(
    path.join(home, 'config.toml'),
    `${config}[projects."/w"]\ntrust_level = "trusted"\n`,
  )
  prepareCodexHome(f.dir, f.env)
  const relaunched = readFileSync(path.join(home, 'config.toml'), 'utf8')

  assert.match(relaunched, /trust_level/u)
  assert.equal(relaunched.split('unified-computer-use@openai-bundled').length, 2)
})

test('Codex’s home keeps its own login and runs signed out without the owner’s', (t) => {
  const f = codexFixture(t)
  const home = path.join(f.dir, 'codex-home')

  mkdirSync(home)
  writeFileSync(path.join(home, 'auth.json'), '{}')
  assert.equal(prepareCodexHome(f.dir, f.env), home)
  assert.equal(readFileSync(path.join(home, 'auth.json'), 'utf8'), '{}')
  rmSync(path.join(f.owner, 'auth.json'))
  rmSync(path.join(home, 'auth.json'))
  assert.equal(prepareCodexHome(f.dir, f.env), home)
})

test('an existing isolated home gains native macOS cleanup without importing personal commands', (t) => {
  const f = codexFixture(t)
  const home = prepareCodexHome(f.dir, f.env)!
  const config = path.join(home, 'config.toml')
  const client = path.join(f.owner, CUA_CLIENT)

  mkdirSync(path.dirname(client), { recursive: true })
  writeFileSync(client, '')
  writeFileSync(path.join(f.owner, 'config.toml'), 'notify = ["private-command"]\n')
  const original = `${readFileSync(config, 'utf8')}\n[projects."/w"]\ntrust_level = "trusted"\n`

  writeFileSync(config, original)
  prepareCodexHome(f.dir, f.env)
  const prepared = readFileSync(config, 'utf8')

  const notify = ['/usr/bin/env', `CODEX_HOME=${f.owner}`, client, 'turn-ended']

  assert.equal(prepared, `notify = ${JSON.stringify(notify)}\n${original}`)
  // Migrate the earlier generated command; it inherited the isolated home.
  writeFileSync(config, `notify = ${JSON.stringify([client, 'turn-ended'])}\n${original}`)
  prepareCodexHome(f.dir, f.env)
  assert.equal(readFileSync(config, 'utf8'), prepared)
})

test('native cleanup preserves an existing root notify and is absent without the App client', (t) => {
  const f = codexFixture(t)
  const home = prepareCodexHome(f.dir, f.env)!
  const config = path.join(home, 'config.toml')

  assert.doesNotMatch(readFileSync(config, 'utf8'), /notify/u)
  const client = path.join(f.owner, CUA_CLIENT)

  mkdirSync(path.dirname(client), { recursive: true })
  writeFileSync(client, '')
  const original = `notify = ["existing"]\n${readFileSync(config, 'utf8')}`

  writeFileSync(config, original)
  prepareCodexHome(f.dir, f.env)
  assert.equal(readFileSync(config, 'utf8'), original)
})

test('Claude Code’s home keeps the owner’s CLAUDE.md files above the workspace out', () => {
  const excludes = claudeHomeSettings('/Users/me/Library/Nuphos/users/u1/workspace')
    .claudeMdExcludes as string[]

  for (const file of [
    '/Users/me/.claude/CLAUDE.md',
    '/Users/me/.claude/rules/**',
    '/Users/me/CLAUDE.md',
    '/Users/me/CLAUDE.local.md',
    '/CLAUDE.md',
  ])
    assert.ok(excludes.includes(file), file)
  assert.ok(
    !excludes.some((file) => file.startsWith('/Users/me/Library/Nuphos/users/u1/workspace/')),
  )
})

test('Claude Code’s home turns off the owner’s claude.ai skills and plugins', () => {
  const settings = claudeHomeSettings('/w')

  assert.equal(settings.syncClaudeAiSkills, false)
  assert.equal(settings.syncClaudeAiPlugins, false)
})

test('the prepared home holds only Nuphos’s own settings, readable by the owner alone', (t) => {
  const userDir = mkdtempSync(path.join(os.tmpdir(), 'claude-home-'))

  t.after(() => {
    rmSync(userDir, { recursive: true, force: true })
  })
  const workspace = path.join(userDir, 'workspace')
  const home = prepareClaudeHome(userDir, workspace)

  assert.equal(home, path.join(userDir, 'claude-home'))
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(home, 'settings.json'), 'utf8')),
    claudeHomeSettings(workspace),
  )
  if (process.platform !== 'win32') assert.equal(statSync(home).mode & 0o777, 0o700)
})

test('rewriting the prepared home keeps the API key the agent signed in with, and only that', (t) => {
  const userDir = mkdtempSync(path.join(os.tmpdir(), 'claude-home-'))

  t.after(() => {
    rmSync(userDir, { recursive: true, force: true })
  })
  const workspace = path.join(userDir, 'workspace')
  const home = prepareClaudeHome(userDir, workspace)

  assert.ok(home)
  writeFileSync(
    path.join(home, 'settings.json'),
    JSON.stringify({ hooks: {}, env: { ANTHROPIC_API_KEY: 'sk-ant-kept', OTHER: 'dropped' } }),
  )
  prepareClaudeHome(userDir, workspace)
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'settings.json'), 'utf8')), {
    ...claudeHomeSettings(workspace),
    env: { ANTHROPIC_API_KEY: 'sk-ant-kept' },
  })
})

test('the runtime links the same custom CODEX_HOME used by local login', (t) => {
  const f = codexFixture(t)
  const home = prepareAgentHome('codex', f.dir, path.join(f.dir, 'workspace'), f.env)

  assert.ok(home)
  assert.equal(readlinkSync(path.join(home, 'auth.json')), path.join(f.owner, 'auth.json'))
})

test('changing CODEX_HOME relinks only isolated symlinks, without copying credentials', (t) => {
  const f = codexFixture(t)
  const home = prepareCodexHome(f.dir, f.env)
  const nextOwner = path.join(f.dir, 'next-owner')

  mkdirSync(nextOwner)
  writeFileSync(path.join(nextOwner, 'auth.json'), '{"new":true}')
  assert.equal(prepareCodexHome(f.dir, { CODEX_HOME: nextOwner }), home)
  assert.ok(home)
  assert.equal(readlinkSync(path.join(home, 'auth.json')), path.join(nextOwner, 'auth.json'))
  assert.equal(readFileSync(path.join(f.owner, 'auth.json'), 'utf8'), '{}')
})

test('on Windows the login follows the owner’s login', (t) => {
  const f = codexFixture(t)
  const home = path.join(f.dir, 'codex-home')
  const link = path.join(home, 'auth.json')

  mkdirSync(home)
  // What earlier Windows builds left behind: a link Codex cannot read.
  symlinkSync(path.join(f.owner, 'auth.json'), link)
  linkOwnerFile(f.owner, home, 'auth.json')
  assert.equal(statSync(link).ino, statSync(path.join(f.owner, 'auth.json')).ino)

  // A write through the link reaches the owner's file.
  writeFileSync(link, '{"tokens":1}')
  assert.equal(readFileSync(path.join(f.owner, 'auth.json'), 'utf8'), '{"tokens":1}')

  // The owner signed in again: the stale hard link follows the new file.
  rmSync(path.join(f.owner, 'auth.json'))
  writeFileSync(path.join(f.owner, 'auth.json'), '{"tokens":2}')
  linkOwnerFile(f.owner, home, 'auth.json')
  assert.equal(readFileSync(link, 'utf8'), '{"tokens":2}')

  // A login made here stays while the owner has none.
  rmSync(path.join(f.owner, 'auth.json'))
  rmSync(link)
  writeFileSync(link, '{"own":true}')
  linkOwnerFile(f.owner, home, 'auth.json')
  assert.equal(readFileSync(link, 'utf8'), '{"own":true}')
})

test('on Windows a login that cannot be linked leaves the current one in place', (t) => {
  const f = codexFixture(t)
  const home = path.join(f.dir, 'codex-home')
  const link = path.join(home, 'auth.json')

  mkdirSync(home)
  writeFileSync(link, '{"own":true}')
  // A directory cannot be hard-linked, so linkSync fails as it does across volumes.
  rmSync(path.join(f.owner, 'auth.json'))
  mkdirSync(path.join(f.owner, 'auth.json'))
  linkOwnerFile(f.owner, home, 'auth.json')
  assert.equal(readFileSync(link, 'utf8'), '{"own":true}')
  assert.deepEqual(readdirSync(home), ['auth.json'])
})

test('on Windows without the owner’s login nothing is linked', (t) => {
  const f = codexFixture(t)
  const home = path.join(f.dir, 'codex-home')

  rmSync(path.join(f.owner, 'auth.json'))
  mkdirSync(home)
  linkOwnerFile(f.owner, home, 'auth.json')
  assert.equal(existsSync(path.join(home, 'auth.json')), false)
})

test('a free Box’s OpenCode signed out of its gifted OpenRouter key falls back to its free model, and no other config changes', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'opencode-home-'))

  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const config = path.join(dir, 'opencode-home', '.config', 'opencode', 'opencode.json')
  const gift = 'openrouter/deepseek/deepseek-v4.1-flash'
  const prepared = (json: unknown) => {
    mkdirSync(path.dirname(config), { recursive: true })
    writeFileSync(config, JSON.stringify(json))
    prepareAgentHome('opencode', dir, path.join(dir, 'workspace'))

    return JSON.parse(readFileSync(config, 'utf8'))
  }
  const kept = [
    { model: gift, provider: { openrouter: { options: { apiKey: 'sk-or-v1-own' } } } },
    { model: gift, provider: { openrouter: { options: { baseURL: 'https://example.test' } } } },
    { model: 'openrouter/other', provider: { openrouter: { options: {} } } },
    { model: 'custom/model', provider: { custom: { options: { baseURL: 'https://x.test' } } } },
  ]

  assert.deepEqual(
    prepared({ model: gift, small_model: gift, provider: { openrouter: { options: {} } } }),
    { model: gift, small_model: gift, provider: {} },
  )
  for (const json of kept) assert.deepEqual(prepared(json), json)
})

test('an Antigravity home is its own, with no link to the account’s login Keychain', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shim-home-'))

  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const home = prepareShimHome('antigravity', dir)

  assert.ok(home)
  assert.equal(existsSync(path.join(home, 'Library')), false)
})

test('the computer’s own Antigravity finds the account’s login Keychain; an added one does not', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'antigravity-home-'))
  const owner = path.join(dir, 'owner')
  const keychains = path.join(owner, 'Library', 'Keychains')

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(keychains, { recursive: true })

  // macOS finds the login Keychain through HOME, which is the agent's own home here.
  const own = prepareAgentHome('antigravity', path.join(dir, 'own'), dir, { HOME: owner })

  assert.ok(own)
  assert.equal(readlinkSync(path.join(own, 'Library', 'Keychains')), keychains)
  // Preparing it again keeps the link.
  assert.equal(prepareAgentHome('antigravity', path.join(dir, 'own'), dir, { HOME: owner }), own)

  const added = prepareIsolatedAgentHome('antigravity', path.join(dir, 'added'), dir)

  assert.ok(added)
  assert.equal(existsSync(path.join(added, 'Library')), false)

  // An account with no Keychain (Linux, Windows) gets no link.
  const plain = prepareAgentHome('antigravity', path.join(dir, 'plain'), dir, {
    HOME: path.join(dir, 'nobody'),
  })

  assert.ok(plain)
  assert.equal(existsSync(path.join(plain, 'Library')), false)
})

const OWNER_LOGINS = {
  grok: ['.grok/auth.json'],
  dsh: ['.dsh/.credentials.yaml'],
  hermes: ['.hermes/auth.json'],
} as const

function ownerLogins(t: { after: (fn: () => void) => void }, files: readonly string[]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'owner-login-'))

  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const owner = path.join(dir, 'owner')

  for (const file of files) {
    mkdirSync(path.dirname(path.join(owner, file)), { recursive: true })
    writeFileSync(path.join(owner, file), '{"token":"terminal"}')
  }

  return { dir, owner, env: { HOME: owner } }
}

for (const [provider, files] of Object.entries(OWNER_LOGINS)) {
  test(`the computer’s own ${provider} starts signed in with the terminal’s login, and an added or Box one does not`, (t) => {
    const f = ownerLogins(t, files)
    const home = prepareAgentHome(provider as 'grok', path.join(f.dir, 'own'), f.dir, f.env)

    assert.ok(home)
    for (const file of files) {
      assert.equal(readFileSync(path.join(home, file), 'utf8'), '{"token":"terminal"}')
      assert.equal(readlinkSync(path.join(home, file)), path.join(f.owner, file))
    }
    const box = prepareAgentHome(provider as 'grok', path.join(f.dir, 'box'), f.dir, f.env, false)
    const added = prepareIsolatedAgentHome(provider as 'grok', path.join(f.dir, 'added'), f.dir)

    for (const file of files) {
      assert.equal(existsSync(path.join(box ?? '', file)), false)
      assert.equal(existsSync(path.join(added ?? '', file)), false)
    }
  })
}

test('the computer’s own MiniMax Code takes no terminal login, and drops one linked before', (t) => {
  const file = '.minimax/auth/prod/cn/mcode-public/auth.json'
  const f = ownerLogins(t, [file])
  const dir = path.join(f.dir, 'own')
  const home = prepareAgentHome('minimax', dir, f.dir, f.env)

  assert.ok(home)
  assert.equal(existsSync(path.join(home, file)), false)

  mkdirSync(path.dirname(path.join(home, file)), { recursive: true })
  symlinkSync(path.join(f.owner, file), path.join(home, file))
  prepareAgentHome('minimax', dir, f.dir, f.env)
  assert.equal(lstatSync(path.join(home, file), { throwIfNoEntry: false }), undefined)
  assert.equal(readFileSync(path.join(f.owner, file), 'utf8'), '{"token":"terminal"}')

  // A sign-in made from Nuphos stays.
  writeFileSync(path.join(home, file), '{"token":"nuphos"}')
  prepareAgentHome('minimax', dir, f.dir, f.env)
  assert.equal(readFileSync(path.join(home, file), 'utf8'), '{"token":"nuphos"}')
})

test('the computer’s own Hermes takes the terminal’s provider with its login, and is signed in only with one', async (t) => {
  const f = ownerLogins(t, ['.hermes/auth.json'])
  const dir = path.join(f.dir, 'own')
  const home = path.join(dir, 'hermes-home')
  const config = () => readFileSync(path.join(home, '.hermes', 'config.yaml'), 'utf8')

  // A terminal login with no provider chosen: Hermes would fail its first turn.
  prepareAgentHome('hermes', dir, f.dir, f.env)
  assert.equal(await homeLogin('hermes', home), false)

  writeFileSync(
    path.join(f.owner, '.hermes', 'config.yaml'),
    'model:\r\n  provider: openai-codex\r\n  default: gpt-5.5\r\nterminal:\r\n  backend: local\r\n',
  )
  writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'model:\n  default: old\nmemory: {}\n')
  prepareAgentHome('hermes', dir, f.dir, f.env)
  assert.equal(config(), 'model:\n  provider: openai-codex\n  default: gpt-5.5\nmemory: {}\n')
  assert.equal(await homeLogin('hermes', home), true)

  // A provider this home already has is its own, past an empty line or a comment too.
  const kept = 'model:\n  default: claude\n\n# chosen here\n  provider: anthropic\n'

  writeFileSync(path.join(home, '.hermes', 'config.yaml'), kept)
  prepareAgentHome('hermes', dir, f.dir, f.env)
  assert.equal(config(), kept)
  assert.equal(await homeLogin('hermes', home), true)

  // The installer's example config, after Hermes saved a provider into it.
  writeFileSync(
    path.join(f.owner, '.hermes', 'config.yaml'),
    'model:\n  # Default model\n  default: "gpt-5.5"\n\n  # Inference provider selection:\n  provider: "openai-codex"\n',
  )
  rmSync(path.join(home, '.hermes', 'config.yaml'))
  prepareAgentHome('hermes', dir, f.dir, f.env)
  assert.equal(config(), 'model:\n  default: gpt-5.5\n  provider: openai-codex\n')
  assert.equal(await homeLogin('hermes', home), true)

  // Neither an empty value nor another section's `provider` names one.
  for (const text of ['model:\n  provider: null\n', 'model:\n  extra:\n    provider: zai\n']) {
    writeFileSync(path.join(home, '.hermes', 'config.yaml'), text)
    assert.equal(await homeLogin('hermes', home), false)
  }

  // A terminal provider written inline is taken too.
  writeFileSync(path.join(f.owner, '.hermes', 'config.yaml'), 'model: {provider: zai}\n')
  rmSync(path.join(home, '.hermes', 'config.yaml'))
  prepareAgentHome('hermes', dir, f.dir, f.env)
  assert.equal(config(), 'model:\n  provider: zai\n')
  assert.equal(await homeLogin('hermes', home), true)
})

test('the computer’s own Hermes takes a terminal `model` section only when it is whole by itself', async (t) => {
  const f = ownerLogins(t, ['.hermes/auth.json'])
  const dir = path.join(f.dir, 'own')
  const home = path.join(dir, 'hermes-home')
  const file = path.join(home, '.hermes', 'config.yaml')
  const config = () => (existsSync(file) ? readFileSync(file, 'utf8') : '')
  const terminal = (settings: string) => {
    writeFileSync(
      path.join(f.owner, '.hermes', 'config.yaml'),
      `model:\n  provider: custom\n${settings}`,
    )
    rmSync(file, { force: true })
    prepareAgentHome('hermes', dir, f.dir, f.env)
  }

  // A section that needs more than it holds is not copied: this home signs in itself.
  for (const settings of [
    '  api_key: made-up\n',
    '  api: made-up\n',
    '  key_env: MADE_UP\n',
    '  api_key_env: MADE_UP\n',
    '  auth_mode: made-up\n',
    '  default:\n    model: local\n    api_key: made-up\n',
    '  base_url: https://someone:made-up@models.example/v1\n',
    '  api_base: https://models.example/v1?key=made-up\n',
    '  base_url: https://models.example/v1#made-up\n',
  ]) {
    terminal(settings)
    assert.doesNotMatch(config(), /made.up|provider/i, settings)
    assert.equal(await homeLogin('hermes', home), false)
  }

  // Either name of the model and of the endpoint is kept.
  for (const settings of [
    '  default: local\n  base_url: https://models.example/v1\n  api_mode: chat_completions\n',
    '  name: local\n  api_base: http://localhost:8000/v1\n  context_length: 32000\n',
  ]) {
    terminal(settings)
    assert.equal(config(), `model:\n  provider: custom\n${settings}`)
  }
})

const DSH_PROFILE = '.dsh/profiles/acp/cordis.patch.yml'
const DSH_TERMINAL_LOGINS = {
  'api-key': 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-test\n',
  'opencode-go': 'version: 1\nrefs:\n  OPENCODE_API_KEY: oc-test\n',
  account:
    'version: 1\nrecords:\n  deepseek-account-platform/default:\n    kind: grant\n    payload:\n      version: 1\n      token: at-test\n      issuer: https://platform.deepseek.com\n  deepseek-account-platform/device:\n    kind: grant\n    payload:\n      id: 00000000-0000-4000-8000-000000000000\n',
}

function dshTerminalLogin(owner: string, login: string) {
  mkdirSync(path.join(owner, '.dsh'), { recursive: true })
  writeFileSync(path.join(owner, '.dsh', '.credentials.yaml'), login)
}

test('the computer’s own DSH takes the route of the terminal’s login, as a sign-in from Nuphos does', (t) => {
  const f = ownerLogins(t, [])
  const dir = path.join(f.dir, 'own')
  const profile = path.join(dir, 'dsh-home', DSH_PROFILE)
  const route = () => (existsSync(profile) ? readFileSync(profile, 'utf8') : undefined)

  // An API key is the `acp` profile's shipped route: nothing to write.
  dshTerminalLogin(f.owner, DSH_TERMINAL_LOGINS['api-key'])
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.equal(route(), undefined)

  dshTerminalLogin(f.owner, DSH_TERMINAL_LOGINS['opencode-go'])
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.match(
    route() ?? '',
    /^- id: llm-pi-ai\n {2}config:\n {4}providers:\n {6}opencode-go:\n {8}apiKeyEnv: OPENCODE_API_KEY\n/m,
  )
  assert.match(route() ?? '', /^ {4}provider: opencode-go\n {4}model: kimi-k3\n/m)

  dshTerminalLogin(f.owner, DSH_TERMINAL_LOGINS.account)
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.match(route() ?? '', /^ {4}provider: deepseek-account\n {4}model: deepseek-v4-pro\n/m)

  // Back on an API key, the route Nuphos wrote goes back to the shipped one.
  dshTerminalLogin(f.owner, DSH_TERMINAL_LOGINS['api-key'])
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.equal(route(), '[]\n')
  assert.equal(
    readlinkSync(path.join(dir, 'dsh-home', '.dsh/.credentials.yaml')),
    path.join(f.owner, '.dsh/.credentials.yaml'),
  )
})

test('the computer’s own DSH takes the terminal’s custom provider, and is signed in with it', async (t) => {
  const f = ownerLogins(t, [])
  const dir = path.join(f.dir, 'own')
  const home = path.join(dir, 'dsh-home')
  const patch = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(f.owner, '.dsh', file)), { recursive: true })
    writeFileSync(path.join(f.owner, '.dsh', file), text)
  }
  const route = () => readFileSync(path.join(home, DSH_PROFILE), 'utf8')

  dshTerminalLogin(f.owner, 'version: 1\nrefs:\n  OLLAMA_API_KEY: ollama\n')
  // As DSH's Models page saves it.
  patch(
    'profiles/web/cordis.patch.yml',
    `- id: llm-pi-ai
  config:
    providers:
      ollama:
        apiKeyEnv: OLLAMA_API_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:11434/v1
        models:
          - id: tiny
      other:
        apiKeyEnv: OTHER_API_KEY
- id: agent-default-model
  config:
    provider: ollama
    model: tiny
`,
  )
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.equal(await homeLogin('dsh', home), true)
  assert.match(route(), /"provider": "ollama",\s+"model": "tiny"/)
  assert.match(route(), /"baseURL": "http:\/\/127\.0\.0\.1:11434\/v1"/)
  assert.doesNotMatch(route(), /OTHER_API_KEY/)

  // The home patch outranks the web profile's.
  patch(
    'cordis.patch.yml',
    '- id: agent-default-model\n  config:\n    provider: ollama\n    model: big\n',
  )
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.match(route(), /"model": "big"/)

  // A key that is gone signs it out.
  dshTerminalLogin(f.owner, 'version: 1\nrefs: {}\n')
  assert.equal(await homeLogin('dsh', home), false)

  // A default whose key the login does not hold leaves the old provider, signed out.
  dshTerminalLogin(f.owner, 'version: 1\nrefs:\n  OLLAMA_API_KEY: ollama\n')
  prepareAgentHome('dsh', dir, f.dir, f.env)
  patch(
    'cordis.patch.yml',
    '- id: agent-default-model\n  config:\n    provider: other\n    model: tiny\n',
  )
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.equal(route(), '[]\n')
  assert.equal(await homeLogin('dsh', home), false)

  // An overlay edited since Nuphos wrote it is left alone, as any other Nuphos did not write.
  patch('cordis.patch.yml', '[]\n')
  prepareAgentHome('dsh', dir, f.dir, f.env)
  const edited = `${route()}# mine\n`

  writeFileSync(path.join(home, DSH_PROFILE), edited)
  prepareAgentHome('dsh', dir, f.dir, f.env)
  // homeLogin answers for it instead of failing to read it.
  assert.equal(await homeLogin('dsh', home), false)
  assert.equal(route(), edited)
  writeFileSync(path.join(home, DSH_PROFILE), '[]\n')

  // Back on a DeepSeek key, with no custom default, the shipped route returns.
  patch('cordis.patch.yml', '[]\n')
  patch('profiles/web/cordis.patch.yml', '[]\n')
  dshTerminalLogin(f.owner, DSH_TERMINAL_LOGINS['api-key'])
  prepareAgentHome('dsh', dir, f.dir, f.env)
  assert.equal(route(), '[]\n')
})

const CUSTOM_DEFAULT = `- id: llm-pi-ai
  config:
    providers:
      ollama:
        apiKeyEnv: OLLAMA_API_KEY
        headers:
          Authorization: Bearer inline
- id: agent-default-model
  config:
    provider: ollama
    model: tiny
`

/** A home of the computer's own, for a terminal DSH whose default is a custom provider. */
function customDsh(t: { after: (fn: () => void) => void }) {
  const f = ownerLogins(t, [])
  const dir = path.join(f.dir, 'own')
  const home = path.join(dir, 'dsh-home')

  dshTerminalLogin(f.owner, 'version: 1\nrefs:\n  OLLAMA_API_KEY: ollama\n')
  writeFileSync(path.join(f.owner, '.dsh', 'cordis.patch.yml'), CUSTOM_DEFAULT)
  const prepare = () => prepareAgentHome('dsh', dir, f.dir, f.env)

  return { ...f, home, overlay: path.join(home, DSH_PROFILE), prepare }
}

test('the custom provider overlay is private each time it is written', (t) => {
  if (process.platform === 'win32') return t.skip('Windows has no file modes')
  const f = customDsh(t)

  f.prepare()
  chmodSync(f.overlay, 0o644)
  f.prepare()
  assert.equal(statSync(f.overlay).mode & 0o777, 0o600)
})

test('the custom provider overlay is not written through a link', (t) => {
  const f = customDsh(t)
  const elsewhere = path.join(f.dir, 'elsewhere.yml')

  writeFileSync(elsewhere, '[]\n')
  mkdirSync(path.dirname(f.overlay), { recursive: true })
  symlinkSync(elsewhere, f.overlay)
  f.prepare()
  assert.equal(readFileSync(elsewhere, 'utf8'), '[]\n')
  assert.equal(lstatSync(f.overlay).isSymbolicLink(), false)
})

test('the custom provider overlay is not written into a linked folder', (t) => {
  const f = customDsh(t)
  const elsewhere = path.join(f.dir, 'elsewhere')
  const target = path.join(elsewhere, path.basename(f.overlay))

  mkdirSync(elsewhere)
  writeFileSync(target, '[]\n')
  mkdirSync(path.dirname(path.dirname(f.overlay)), { recursive: true })
  symlinkSync(elsewhere, path.dirname(f.overlay), 'junction')
  f.prepare()
  assert.equal(readFileSync(target, 'utf8'), '[]\n')
})

test('a file or link left at the temporary name is replaced, not written into', (t) => {
  const f = customDsh(t)
  const next = `${f.overlay}.${String(process.pid)}.tmp`
  const elsewhere = path.join(f.dir, 'elsewhere.yml')

  writeFileSync(elsewhere, '[]\n')
  mkdirSync(path.dirname(f.overlay), { recursive: true })
  symlinkSync(elsewhere, next)
  f.prepare()
  assert.equal(readFileSync(elsewhere, 'utf8'), '[]\n')
  assert.equal(lstatSync(f.overlay).isSymbolicLink(), false)

  rmSync(f.overlay)
  writeFileSync(next, '', { mode: 0o644 })
  f.prepare()
  if (process.platform !== 'win32') assert.equal(statSync(f.overlay).mode & 0o777, 0o600)
})

test('signing DSH out of Nuphos removes the provider it copied from the terminal', (t) => {
  const f = customDsh(t)

  f.prepare()
  // A conversation's home mirrors this one.
  const session = path.join(f.home, '.nuphos', 'session-homes', 'one', DSH_PROFILE)

  mkdirSync(path.dirname(session), { recursive: true })
  writeFileSync(session, readFileSync(f.overlay))
  deleteAgentCredentials('dsh', f.home)
  assert.equal(existsSync(f.overlay), false)
  assert.equal(existsSync(session), false)
  f.prepare()
  assert.equal(existsSync(f.overlay), false)
})

test('DSH keeps the route of its own sign-in, of a profile Nuphos did not write, and of a sign-out', (t) => {
  const f = ownerLogins(t, [])

  dshTerminalLogin(f.owner, DSH_TERMINAL_LOGINS['opencode-go'])

  // Its own login, from a sign-in made in Nuphos.
  const own = path.join(f.dir, 'own', 'dsh-home')

  mkdirSync(path.join(own, '.dsh'), { recursive: true })
  writeFileSync(path.join(own, '.dsh/.credentials.yaml'), DSH_TERMINAL_LOGINS['opencode-go'])
  prepareAgentHome('dsh', path.join(f.dir, 'own'), f.dir, f.env)
  assert.equal(existsSync(path.join(own, DSH_PROFILE)), false)

  // A profile someone wrote by hand.
  const custom = path.join(f.dir, 'custom', 'dsh-home', DSH_PROFILE)
  const mine = '- id: acp\n  config:\n    model: deepseek-v4-pro\n'

  mkdirSync(path.dirname(custom), { recursive: true })
  writeFileSync(custom, mine)
  prepareAgentHome('dsh', path.join(f.dir, 'custom'), f.dir, f.env)
  assert.equal(readFileSync(custom, 'utf8'), mine)

  // Signed out from Nuphos: no link, so no route.
  const out = path.join(f.dir, 'out', 'dsh-home')

  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, OWNER_LOGIN_OFF), '')
  prepareAgentHome('dsh', path.join(f.dir, 'out'), f.dir, f.env)
  assert.equal(existsSync(path.join(out, DSH_PROFILE)), false)
})

test('a terminal login made later is linked, and one removed later drops the link', (t) => {
  const f = ownerLogins(t, [])
  const dir = path.join(f.dir, 'own')
  const file = '.grok/auth.json'

  assert.ok(prepareAgentHome('grok', dir, f.dir, f.env))
  assert.equal(existsSync(path.join(dir, 'grok-home', file)), false)
  mkdirSync(path.join(f.owner, '.grok'), { recursive: true })
  writeFileSync(path.join(f.owner, file), '{"token":"terminal"}')
  prepareAgentHome('grok', dir, f.dir, f.env)
  assert.equal(statSync(path.join(dir, 'grok-home', file)).isFile(), true)
  rmSync(path.join(f.owner, file))
  prepareAgentHome('grok', dir, f.dir, f.env)
  assert.equal(lstatSync(path.join(dir, 'grok-home', file), { throwIfNoEntry: false }), undefined)
})

test('a login already in the agent’s home is kept over the terminal’s', (t) => {
  const f = ownerLogins(t, ['.grok/auth.json'])
  const own = path.join(f.dir, 'own', 'grok-home', '.grok')

  mkdirSync(own, { recursive: true })
  writeFileSync(path.join(own, 'auth.json'), '{"token":"nuphos"}')
  prepareAgentHome('grok', path.join(f.dir, 'own'), f.dir, f.env)
  assert.equal(readFileSync(path.join(own, 'auth.json'), 'utf8'), '{"token":"nuphos"}')
})

test('a sign-out from Nuphos stays: the terminal’s login is not linked back, and stays in the terminal', (t) => {
  const f = ownerLogins(t, ['.grok/auth.json'])
  const dir = path.join(f.dir, 'own')
  const home = prepareAgentHome('grok', dir, f.dir, f.env)

  assert.ok(home)
  deleteAgentCredentials('grok', home)
  prepareAgentHome('grok', dir, f.dir, f.env)
  assert.equal(lstatSync(path.join(home, '.grok/auth.json'), { throwIfNoEntry: false }), undefined)
  assert.equal(readFileSync(path.join(f.owner, '.grok/auth.json'), 'utf8'), '{"token":"terminal"}')
})

test('Pi keeps its own login: each conversation copies it, which would spend the terminal’s refresh token', (t) => {
  const f = ownerLogins(t, ['.pi/agent/auth.json'])
  const home = prepareAgentHome('pi', path.join(f.dir, 'own'), f.dir, f.env)

  assert.equal(existsSync(path.join(home ?? f.dir, '.pi/agent/auth.json')), false)
})

function ownerPi(t: { after: (fn: () => void) => void }) {
  const f = ownerLogins(t, [])
  const pi = path.join(f.owner, '.pi', 'agent')

  mkdirSync(pi, { recursive: true })
  writeFileSync(
    path.join(pi, 'auth.json'),
    JSON.stringify({
      anthropic: { type: 'oauth', refresh: 'one-time', access: 'a', expires: 1 },
      openai: { type: 'api_key', key: 'sk-terminal' },
    }),
  )
  writeFileSync(
    path.join(pi, 'models.json'),
    JSON.stringify({ providers: { local: { baseUrl: 'http://localhost:11434/v1' } } }),
  )
  writeFileSync(
    path.join(pi, 'settings.json'),
    JSON.stringify({ defaultProvider: 'local', defaultModel: 'qwen3', packages: ['npm:x'] }),
  )

  return { ...f, own: path.join(f.dir, 'own') }
}

const piFile = (home: string | undefined, name: string) =>
  JSON.parse(readFileSync(path.join(home ?? '', '.pi', 'agent', name), 'utf8'))

test('the computer’s own Pi starts with the terminal’s model, providers and API keys, never its OAuth login', (t) => {
  const f = ownerPi(t)
  const home = prepareAgentHome('pi', f.own, f.dir, f.env)

  assert.deepEqual(piFile(home, 'auth.json'), { openai: { type: 'api_key', key: 'sk-terminal' } })
  assert.deepEqual(piFile(home, 'models.json'), {
    providers: { local: { baseUrl: 'http://localhost:11434/v1' } },
  })
  assert.deepEqual(piFile(home, 'settings.json'), {
    defaultProvider: 'local',
    defaultModel: 'qwen3',
  })
  const box = prepareAgentHome('pi', path.join(f.dir, 'box'), f.dir, f.env, false)
  const added = prepareIsolatedAgentHome('pi', path.join(f.dir, 'added'), f.dir)

  for (const name of ['auth.json', 'models.json', 'settings.json']) {
    assert.equal(existsSync(path.join(box ?? '', '.pi', 'agent', name)), false)
    assert.equal(existsSync(path.join(added ?? '', '.pi', 'agent', name)), false)
  }
})

test('Pi’s own entries in its Nuphos home are kept, and the terminal’s missing ones are added', (t) => {
  const f = ownerPi(t)
  const agent = path.join(f.own, 'pi-home', '.pi', 'agent')
  const nuphos = {
    'auth.json': {
      deepseek: { type: 'api_key', key: 'sk-nuphos' },
      openai: { type: 'api_key', key: 'sk-own' },
    },
    'models.json': { providers: { local: { baseUrl: 'http://own:1/v1' }, other: {} } },
    'settings.json': { defaultProvider: 'deepseek', defaultModel: 'deepseek-chat', theme: 'dark' },
  }

  mkdirSync(agent, { recursive: true })
  for (const [name, value] of Object.entries(nuphos))
    writeFileSync(path.join(agent, name), JSON.stringify(value))
  const home = prepareAgentHome('pi', f.own, f.dir, f.env)

  assert.deepEqual(piFile(home, 'auth.json'), nuphos['auth.json'])
  assert.deepEqual(piFile(home, 'models.json'), nuphos['models.json'])
  assert.deepEqual(piFile(home, 'settings.json'), nuphos['settings.json'])
})

test('the terminal’s default provider and model are taken together, never one beside the home’s other', (t) => {
  const f = ownerPi(t)
  const agent = path.join(f.own, 'pi-home', '.pi', 'agent')

  mkdirSync(agent, { recursive: true })
  writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider: 'deepseek' }))
  const home = prepareAgentHome('pi', f.own, f.dir, f.env)

  assert.deepEqual(piFile(home, 'settings.json'), { defaultProvider: 'deepseek' })
})

test('a Pi file in the Nuphos home that is not a JSON object is left as it is', (t) => {
  const f = ownerPi(t)
  const agent = path.join(f.own, 'pi-home', '.pi', 'agent')

  mkdirSync(agent, { recursive: true })
  writeFileSync(path.join(agent, 'auth.json'), '{ broken')
  writeFileSync(path.join(agent, 'settings.json'), '[]')
  const home = prepareAgentHome('pi', f.own, f.dir, f.env)

  assert.equal(readFileSync(path.join(home ?? '', '.pi', 'agent', 'auth.json'), 'utf8'), '{ broken')
  assert.equal(readFileSync(path.join(home ?? '', '.pi', 'agent', 'settings.json'), 'utf8'), '[]')
  assert.deepEqual(piFile(home, 'models.json'), {
    providers: { local: { baseUrl: 'http://localhost:11434/v1' } },
  })
})

test('a Nuphos Pi home that already has a hand-typed key still gets the terminal’s model and keys', (t) => {
  const f = ownerPi(t)
  const agent = path.join(f.own, 'pi-home', '.pi', 'agent')

  mkdirSync(agent, { recursive: true })
  writeFileSync(
    path.join(agent, 'auth.json'),
    JSON.stringify({ deepseek: { type: 'api_key', key: 'sk-nuphos' } }),
  )
  writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ theme: 'dark' }))
  const home = prepareAgentHome('pi', f.own, f.dir, f.env)

  assert.deepEqual(piFile(home, 'auth.json'), {
    deepseek: { type: 'api_key', key: 'sk-nuphos' },
    openai: { type: 'api_key', key: 'sk-terminal' },
  })
  assert.deepEqual(piFile(home, 'settings.json'), {
    theme: 'dark',
    defaultProvider: 'local',
    defaultModel: 'qwen3',
  })
})

test('a Pi signed out from Nuphos does not take the terminal’s API keys back', (t) => {
  const f = ownerPi(t)
  const home = prepareAgentHome('pi', f.own, f.dir, f.env)

  assert.ok(home)
  deleteAgentCredentials('pi', home)
  prepareAgentHome('pi', f.own, f.dir, f.env)
  assert.equal(existsSync(path.join(home, '.pi', 'agent', 'auth.json')), false)
})

test('Pi’s terminal directory follows PI_CODING_AGENT_DIR', (t) => {
  const f = ownerPi(t)
  const custom = path.join(f.dir, 'custom-pi')

  mkdirSync(custom)
  writeFileSync(path.join(custom, 'settings.json'), JSON.stringify({ defaultModel: 'other' }))
  const home = prepareAgentHome('pi', f.own, f.dir, { ...f.env, PI_CODING_AGENT_DIR: custom })

  assert.deepEqual(piFile(home, 'settings.json'), { defaultModel: 'other' })
  assert.equal(existsSync(path.join(home ?? '', '.pi', 'agent', 'auth.json')), false)
})
