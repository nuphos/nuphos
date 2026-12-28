import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { codexModeEnv } from './codex-mode.ts'
import {
  agentCliEnv,
  agentEnv,
  agentLoginEnv,
  deriveControlKey,
  openabConfigToml,
  openabEnv,
} from './config.ts'

import type { LocalRuntimeLaunch } from './config.ts'

const adapter = {
  entry: '/b/adapters/claude-code/index.js',
  bridge: '/b/adapters/claude-code/mcp-http-bridge.mjs',
  version: 'claude-agent-acp@0.74.0',
}
const launch: LocalRuntimeLaunch = {
  provider: 'claude-code',
  bundle: { root: '/b', openab: '/b/openab', adapters: { 'claude-code': adapter } },
  adapter,
  nodeExecPath: '/Applications/Nuphos.app/Contents/MacOS/Nuphos',
  cliPath: '/Users/me/.local/bin/claude',
  agentHome: '/data/users/u1/claude-home',
  workspace: '/data/users/u1/workspace',
  openabHome: '/data/users/u1/openab-home',
  port: 43210,
  authKey: 'a'.repeat(64),
  env: { HOME: '/Users/me', PATH: '/usr/bin', AWS_SECRET_ACCESS_KEY: 'secret' },
}

test('Claude Code runs from a config dir of Nuphos’s own, with the platform credential store', () => {
  const env = agentEnv(launch)

  assert.equal(env.CLAUDE_CONFIG_DIR, '/data/users/u1/claude-home')
  assert.equal(
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
    process.platform === 'darwin' ? '' : launch.agentHome,
  )
  assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false')
  assert.match(openabConfigToml(launch), /^CLAUDE_CONFIG_DIR = "\/data\/users\/u1\/claude-home"$/mu)
})

test('the agent is told where the backend proxy is kept, never given it as its own', () => {
  const file = '/data/backend-proxy'
  const env = agentEnv({ ...launch, env: { ...launch.env, NUPHOS_BACKEND_PROXY_FILE: file } })

  assert.equal(env.NUPHOS_BACKEND_PROXY_FILE, file)
  assert.deepEqual(
    Object.keys(env).filter((key) => /^(?:https?|all)_proxy$/iu.test(key)),
    [],
  )
  assert.equal('NUPHOS_BACKEND_PROXY_FILE' in agentEnv(launch), false)
})

test('a custom terminal credential store does not load personal settings', () => {
  const env = agentEnv({
    ...launch,
    env: { ...launch.env, CLAUDE_CONFIG_DIR: '/Users/me/.claude-work' },
  })

  assert.equal(env.CLAUDE_CONFIG_DIR, '/data/users/u1/claude-home')
  assert.equal(
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
    process.platform === 'darwin' ? '/Users/me/.claude-work' : launch.agentHome,
  )
})

test('Claude keeps the host home for Keychain access and filters the owner’s environment', () => {
  const env = agentEnv(launch)

  assert.equal(env.HOME, '/Users/me')
  assert.equal(env.CLAUDE_CODE_EXECUTABLE, launch.cliPath)
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(env.NUPHOS_RUNTIME_WORKSPACE, launch.workspace)
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined)
})

test('the adapter gets the script a Claude Code .cmd shim runs, which it can start', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'nuphos-claude-js-'))
  const script = path.join(root, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  const shim = path.join(root, 'claude.cmd')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.dirname(script), { recursive: true })
  writeFileSync(script, '', { mode: 0o755 })
  writeFileSync(shim, '"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n')

  assert.equal(agentEnv({ ...launch, cliPath: shim }).CLAUDE_CODE_EXECUTABLE, script)
})

test('an agent keeps the temp folder of a Windows user', () => {
  const temp = 'C:\\Users\\me\\AppData\\Local\\Temp'

  for (const provider of ['claude-code', 'codex', 'dsh'] as const) {
    const env = agentEnv({ ...launch, provider, env: { ...launch.env, TEMP: temp, TMP: temp } })

    assert.equal(env.TEMP, temp)
    assert.equal(env.TMP, temp)
  }
})

test('an agent sees a proxy its terminal sets only through ALL_PROXY', () => {
  const proxy = 'socks5://127.0.0.1:7890'

  for (const provider of ['claude-code', 'codex'] as const) {
    const env = agentEnv({
      ...launch,
      provider,
      env: { ...launch.env, ALL_PROXY: proxy, all_proxy: proxy },
    })

    assert.equal(env.ALL_PROXY, proxy)
    assert.equal(env.all_proxy, proxy)
  }
})

test('only Claude Code learns where its host hands over the vault’s Claude Code token', () => {
  const vault = {
    ...launch,
    env: { ...launch.env, NUPHOS_VAULT_SOCKET: '/run/v/token.sock', NUPHOS_VAULT_KEY: 'k' },
  }
  const env = agentEnv(vault)

  assert.equal(env.NUPHOS_VAULT_SOCKET, '/run/v/token.sock')
  assert.equal(env.NUPHOS_VAULT_KEY, 'k')
  assert.equal(agentEnv(launch).NUPHOS_VAULT_SOCKET, undefined)
  for (const provider of ['codex', 'pi'] as const) {
    const other = agentEnv({ ...vault, provider })

    assert.equal(other.NUPHOS_VAULT_SOCKET, undefined)
    assert.equal(other.NUPHOS_VAULT_KEY, undefined)
  }
})

test('openab listens on loopback only, with a control key it cannot confuse with the password', () => {
  const env = openabEnv(launch)

  assert.equal(env.GATEWAY_LISTEN, '127.0.0.1:43210')
  assert.equal(env.OPENAB_ACP_AUTH_KEY, launch.authKey)
  assert.notEqual(env.OPENAB_ACP_CONTROL_KEY, launch.authKey)
  const transportKey = launch.authKey

  assert.equal(
    deriveControlKey(transportKey),
    createHmac('sha256', transportKey).update('nuphos-runtime-control-v1').digest('hex'),
  )
  assert.equal(env.HOME, launch.openabHome)
})

const jobsOf = (env: Record<string, string>) =>
  JSON.parse(env.OPENAB_RUNTIME_JOBS ?? 'null') as Record<string, string[]> | null

test('the runtime offers only its bundled fixed programs as jobs', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bundle-'))
  const bundled = { ...launch, bundle: { ...launch.bundle, root } }

  try {
    assert.equal(openabEnv(bundled).OPENAB_RUNTIME_JOBS, undefined)
    writeFileSync(path.join(root, 'attachment-job.mjs'), '')
    if (process.platform === 'win32') return assert.equal(jobsOf(openabEnv(bundled)), null)
    const node = ['/usr/bin/env', 'ELECTRON_RUN_AS_NODE=1']
    const attachments = [...node, launch.nodeExecPath, path.join(root, 'attachment-job.mjs')]

    assert.deepEqual(jobsOf(openabEnv(bundled)), { attachments })
    // Every computer reclaims an archived conversation's home with its own fixed program.
    writeFileSync(path.join(root, 'session-home-reclaim-job.mjs'), '')
    const reclaim = (home: string, nodeExecPath: string) => [
      ...node,
      `HOME=${home}`,
      nodeExecPath,
      path.join(root, 'session-home-reclaim-job.mjs'),
    ]

    assert.deepEqual(jobsOf(openabEnv(bundled)), {
      attachments,
      'session-homes': reclaim('/Users/me', launch.nodeExecPath),
      'session-homes-v2': reclaim('/Users/me', launch.nodeExecPath),
    })
    // Each job is an argv array, so a path with a space still runs.
    const spaced = jobsOf(
      openabEnv({
        ...bundled,
        nodeExecPath: '/Apps/Nuphos 2.app/Nuphos',
        env: { ...launch.env, HOME: '/Users/Jane Doe' },
      }),
    )

    assert.deepEqual(
      spaced?.['session-homes'],
      reclaim('/Users/Jane Doe', '/Apps/Nuphos 2.app/Nuphos'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// openab runs a job with only its own, isolated HOME; the adapter makes session homes under
// the user's. Run the job as openab does and the archived conversation's home must go.
test('the session-homes job removes a home where the adapter made it', (t) => {
  if (process.platform === 'win32') return t.skip('no runtime jobs on Windows')
  const root = mkdtempSync(path.join(tmpdir(), 'jobs-'))
  const user = path.join(root, 'Jane Doe')
  const homes = path.join(user, '.nuphos', 'session-homes')
  const archived = createHash('sha256').update('archived').digest('hex')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(homes, archived), { recursive: true })
  mkdirSync(path.join(homes, createHash('sha256').update('other').digest('hex')))
  copyFileSync(
    new URL(
      '../../../../backend/src/lib/claude-code-preview/session-home-reclaim-job.mjs',
      import.meta.url,
    ),
    path.join(root, 'session-home-reclaim-job.mjs'),
  )
  const env = openabEnv({
    ...launch,
    bundle: { ...launch.bundle, root },
    nodeExecPath: process.execPath,
    openabHome: path.join(root, 'openab-home'),
    env: { ...launch.env, HOME: user },
  })
  const argv = jobsOf(env)?.['session-homes']

  assert.ok(argv)
  const run = spawnSync(argv[0], argv.slice(1), {
    env: { HOME: env.HOME, PATH: '/usr/bin:/bin' },
    input: JSON.stringify({ sessionId: 'archived' }),
  })

  assert.equal(JSON.parse(run.stdout.toString()).result, 'removed')
  assert.equal(existsSync(path.join(homes, archived)), false)
  assert.equal(readdirSync(homes).length, 1)
})

test('every computer runs the panel scripts the backend sends, with their budget', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bundle-'))
  const bundled = { ...launch, bundle: { ...launch.bundle, root } }
  const node = ['/usr/bin/env', 'ELECTRON_RUN_AS_NODE=1', launch.nodeExecPath]

  try {
    writeFileSync(path.join(root, 'attachment-job.mjs'), '')
    writeFileSync(path.join(root, 'panel-job.mjs'), '')
    if (process.platform === 'win32') return

    const env = openabEnv(bundled)

    assert.deepEqual(jobsOf(env), {
      attachments: [...node, path.join(root, 'attachment-job.mjs')],
      panel: [...node, '--max-old-space-size=512', path.join(root, 'panel-job.mjs')],
    })
    assert.equal(env.OPENAB_RUNTIME_JOB_MAX_TIMEOUT_MS, '300000')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the config quotes paths as TOML strings', () => {
  const toml = openabConfigToml({ ...launch, workspace: 'C:\\Users\\me "x"' })

  assert.match(toml, /working_dir = "C:\\\\Users\\\\me \\"x\\""/u)
  assert.match(toml, /^\[agent\.env\]$/mu)
})

test(
  'every bash the agent runs reads the current conversation token, not the spawn-time one',
  { skip: process.platform === 'win32' },
  () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nuphos-guard-'))
    const credentials = path.join(root, 'credentials')

    try {
      mkdirSync(credentials)
      copyFileSync(
        path.join(import.meta.dirname, '../../../../runtime/image/runtime-guard.sh'),
        path.join(root, 'runtime-guard.sh'),
      )
      const { BASH_ENV } = agentEnv({ ...launch, bundle: { ...launch.bundle, root } })
      const token = () =>
        spawnSync('/bin/bash', ['-c', 'printf %s "$NUPHOS_TOKEN"'], {
          env: {
            PATH: process.env.PATH,
            BASH_ENV,
            OPENAB_CREDENTIALS_DIR: credentials,
            NUPHOS_TOKEN: 'spawn',
          },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).stdout

      writeFileSync(path.join(credentials, 'NUPHOS_TOKEN'), 'turn-1')
      assert.equal(token(), 'turn-1')
      writeFileSync(path.join(credentials, 'NUPHOS_TOKEN'), 'turn-2')
      assert.equal(token(), 'turn-2')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)

test('an idle agent is reaped after an hour', () => {
  assert.match(openabConfigToml(launch), /^\[pool\]\nsession_ttl_hours = 1$/mu)
})

test('only Cursor keeps a warmed agent ready (#5158)', () => {
  assert.doesNotMatch(openabConfigToml(launch), /prewarm/u)
  assert.match(openabConfigToml({ ...launch, provider: 'cursor' }), /^prewarm = true$/mu)
})

test('Codex keeps an isolated home, never the owner’s CODEX_HOME', () => {
  const env = agentEnv({
    ...launch,
    provider: 'codex',
    cliPath: '/Users/me/.local/bin/codex',
    agentHome: '/data/users/u1/codex-home',
    env: { ...launch.env, CODEX_HOME: '/Users/me/codex-work' },
  })

  assert.equal(env.CODEX_PATH, '/Users/me/.local/bin/codex')
  assert.equal(env.CODEX_HOME, '/data/users/u1/codex-home')
  assert.equal(env.CLAUDE_CODE_EXECUTABLE, undefined)
  assert.equal(env.CLAUDE_CONFIG_DIR, undefined)
})

test('only Codex on Android starts in full-access mode, because a phone cannot sandbox it', () => {
  assert.deepEqual(codexModeEnv('codex', 'android', {}), {
    INITIAL_AGENT_MODE: 'agent-full-access',
  })
  for (const platform of ['darwin', 'linux', 'win32'] as const)
    assert.deepEqual(codexModeEnv('codex', platform, {}), {})
  assert.deepEqual(codexModeEnv('claude-code', 'android', {}), {})
  if (process.platform !== 'android')
    assert.equal(agentEnv({ ...launch, provider: 'codex' }).INITIAL_AGENT_MODE, undefined)
})

test('elsewhere Codex starts in full-access mode only where the computer opts in', () => {
  const optIn = (value: string) => ({ ...launch.env, NUPHOS_CODEX_FULL_ACCESS: value })
  const mode = (provider: LocalRuntimeLaunch['provider'], env: NodeJS.ProcessEnv) =>
    agentEnv({ ...launch, provider, env }).INITIAL_AGENT_MODE

  for (const value of ['1', 'true', 'TRUE', ' 1 '])
    assert.equal(mode('codex', optIn(value)), 'agent-full-access', value)
  for (const value of ['', '0', 'false', 'yes', 'on'])
    assert.equal(mode('codex', optIn(value)), undefined, value)
  for (const provider of ['claude-code', 'grok', 'opencode'] as const)
    assert.equal(mode(provider, optIn('1')), undefined, provider)
})

test('an explicit default Keychain override wins over a custom terminal config', () => {
  const env = agentEnv({
    ...launch,
    env: { ...launch.env, CLAUDE_CONFIG_DIR: '/personal', CLAUDE_SECURESTORAGE_CONFIG_DIR: '' },
  })

  assert.equal(env.CLAUDE_CONFIG_DIR, launch.agentHome)
  assert.equal(
    env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
    process.platform === 'darwin' ? '' : launch.agentHome,
  )
})

const loginArgv = (env: Record<string, string>) =>
  JSON.parse(env.OPENAB_RUNTIME_LOGIN_COMMAND ?? 'null') as unknown

test('tunnel sign-in uses bundled wrappers and each provider’s isolated credential directory', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nuphos-login-wrappers-'))
  // macOS keeps the user's HOME for the Keychain; openab's own HOME stays isolated.
  const prefix =
    process.platform === 'darwin' ? ['/usr/bin/env', 'HOME=/Users/me', 'USERPROFILE=/Users/me'] : []

  try {
    for (const provider of ['claude-code', 'codex'] as const) {
      const wrapper = path.join(root, provider === 'codex' ? 'codex-login.mjs' : 'claude-login.mjs')

      writeFileSync(wrapper, '')
      const env = agentLoginEnv({ ...launch, provider, bundle: { ...launch.bundle, root } })

      assert.deepEqual(loginArgv(env), [
        ...prefix,
        launch.nodeExecPath,
        wrapper,
        ...(provider === 'codex' ? ['--install'] : []),
      ])
      assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined)
      if (provider === 'codex') {
        assert.equal(env.CODEX_EXECUTABLE, launch.cliPath)
        assert.equal(env.NUPHOS_CODEX_AUTH_DIRECTORY, launch.agentHome)
      } else assert.equal(env.CLAUDE_CONFIG_DIR, launch.agentHome)
    }
    // Grok Build and OpenCode run the image's wrappers, told the CLI and the agent's home.
    for (const provider of ['grok', 'antigravity', 'opencode'] as const) {
      const wrapper = path.join(root, `${provider}-login.mjs`)

      writeFileSync(wrapper, '')
      const env = agentLoginEnv({ ...launch, provider, bundle: { ...launch.bundle, root } })

      assert.deepEqual(loginArgv(env), [...prefix, launch.nodeExecPath, wrapper])
      assert.equal(env.NUPHOS_AGENT_EXECUTABLE, launch.cliPath)
      assert.equal(env.NUPHOS_AGENT_HOME, launch.agentHome)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// fnm keeps Node under ~/Library/Application Support, and a home can have a space too.
test('a path with a space still offers sign-in', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nuphos login wrappers '))
  const node = '/Users/Jane Doe/Library/Application Support/fnm/node-versions/v22/bin/node'
  const home = '/Users/Jane Doe'

  try {
    writeFileSync(path.join(root, 'antigravity-login.mjs'), '')
    const env = agentLoginEnv({
      ...launch,
      provider: 'antigravity',
      nodeExecPath: node,
      bundle: { ...launch.bundle, root },
      env: { ...launch.env, HOME: home },
    })
    const prefix =
      process.platform === 'darwin' ? ['/usr/bin/env', `HOME=${home}`, `USERPROFILE=${home}`] : []

    assert.deepEqual(loginArgv(env), [...prefix, node, path.join(root, 'antigravity-login.mjs')])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test(
  'macOS sign-in without a HOME is left to the computer',
  { skip: process.platform !== 'darwin' },
  () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nuphos-login-wrappers-'))

    try {
      writeFileSync(path.join(root, 'claude-login.mjs'), '')
      const bundled = { ...launch, bundle: { ...launch.bundle, root } }

      assert.equal(openabEnv(bundled).HOME, launch.openabHome)
      assert.deepEqual(agentLoginEnv({ ...bundled, env: { ...launch.env, HOME: '' } }), {})
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)

test('Antigravity keeps its token where its environment says: the OS keyring, or a file when asked', () => {
  const env = (provider: 'antigravity' | 'grok', userEnv: NodeJS.ProcessEnv) =>
    agentCliEnv({ provider, cliPath: '/bin/agy', agentHome: '/home/a', env: userEnv })
  const fileLogin = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }

  // The computer's own Antigravity shares the sign-in its terminal CLI keeps in the OS keyring.
  assert.equal(env('antigravity', {}).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined)
  // An added one, or one on a Box, is started with the file its own home keeps.
  assert.equal(env('antigravity', fileLogin).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
  assert.equal(env('grok', {}).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined)
})

test('shim agents keep host HOME for session homes while keeping NUPHOS_AGENT_HOME isolated', () => {
  const agyLaunch = {
    ...launch,
    provider: 'antigravity' as const,
    cliPath: '/usr/local/bin/agy',
    agentHome: '/data/users/u1/antigravity-home',
  }
  const running = agentEnv(agyLaunch)
  const probing = agentCliEnv(agyLaunch)

  assert.equal(running.HOME, '/Users/me')
  assert.equal(running.NUPHOS_AGENT_HOME, '/data/users/u1/antigravity-home')
  assert.equal(probing.HOME, '/data/users/u1/antigravity-home')
})
