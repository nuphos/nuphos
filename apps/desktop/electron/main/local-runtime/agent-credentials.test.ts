import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { credentialsLeft, deleteAgentCredentials } from './agent-credentials.ts'

function home(t: { after: (fn: () => void) => void }, files: Record<string, string>) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-agent-credentials-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), contents)
  }
  const left = () => Object.keys(files).filter((file) => existsSync(path.join(root, file)))
  const json = (file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8')) as unknown

  return { root, left, json }
}

test('Claude Code loses its logins and API key, and keeps its settings and sessions', (t) => {
  const { root, left, json } = home(t, {
    '.credentials.json': '{"claudeAiOauth":{}}',
    '.nuphos-oauth-token.json': '{"token":"x"}',
    '.claude.json': '{"projects":{}}',
    'projects/work/session.jsonl': '{}\n',
    'settings.json': JSON.stringify({
      syncClaudeAiSkills: false,
      env: { ANTHROPIC_API_KEY: 'sk-ant', OTHER: '1' },
    }),
  })

  deleteAgentCredentials('claude-code', root)
  assert.deepEqual(left(), ['.claude.json', 'projects/work/session.jsonl', 'settings.json'])
  assert.deepEqual(json('settings.json'), { syncClaudeAiSkills: false, env: { OTHER: '1' } })
})

test('Codex loses its login and revision, and keeps its config and sessions', (t) => {
  const { root, left } = home(t, {
    'auth.json': '{}',
    '.nuphos-auth-revision': 'r1',
    'config.toml': 'cli_auth_credentials_store = "file"\n',
    'sessions/2026/rollout.jsonl': '{}\n',
  })

  deleteAgentCredentials('codex', root)
  assert.deepEqual(left(), ['config.toml', 'sessions/2026/rollout.jsonl'])
})

test('Grok Build loses its login file only', (t) => {
  const { root, left } = home(t, { '.grok/auth.json': '{}', '.grok/settings.json': '{}' })

  deleteAgentCredentials('grok', root)
  assert.deepEqual(left(), ['.grok/settings.json'])
})

test('Oh My Pi loses its database with its WAL, and keeps its models, config and sessions', (t) => {
  const { root, left } = home(t, {
    '.omp/agent/agent.db': 'sqlite',
    '.omp/agent/agent.db-wal': 'wal',
    '.omp/agent/agent.db-shm': 'shm',
    '.omp/agent/models.db': 'sqlite',
    '.omp/agent/config.yml': '{}',
    '.omp/agent/sessions/one.jsonl': '{}',
  })

  deleteAgentCredentials('omp', root)
  assert.deepEqual(left(), [
    '.omp/agent/models.db',
    '.omp/agent/config.yml',
    '.omp/agent/sessions/one.jsonl',
  ])
})

test('the copies of a login in each conversation home go too, and their sessions stay', (t) => {
  const session = '.nuphos/session-homes/abc'
  const { root, left } = home(t, {
    '.pi/agent/auth.json': '{}',
    '.pi/agent/settings.json': '{}',
    // Pi copies its login into each conversation's home.
    [`${session}/.pi/agent/auth.json`]: '{"key":"old"}',
    [`${session}/.pi/agent/settings.json`]: '{}',
    [`${session}/.pi/agent/sessions/1.jsonl`]: '{}',
    [`${session}.teammate/.pi/agent/auth.json`]: '{}',
    // The marker session-home.mjs keeps beside the homes, not a home itself.
    '.nuphos/session-homes/.sweep': '1',
  })

  deleteAgentCredentials('pi', root)
  assert.deepEqual(left(), [
    '.pi/agent/settings.json',
    `${session}/.pi/agent/settings.json`,
    `${session}/.pi/agent/sessions/1.jsonl`,
    '.nuphos/session-homes/.sweep',
  ])
})

test(
  'conversation homes that cannot be listed fail the deletion, rather than keep their logins',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  (t) => {
    const sessions = '.nuphos/session-homes'
    const { root } = home(t, {
      '.pi/agent/auth.json': '{}',
      [`${sessions}/a/.pi/agent/auth.json`]: '{}',
    })

    chmodSync(path.join(root, sessions), 0o000)
    try {
      assert.throws(() => deleteAgentCredentials('pi', root), /EACCES/u)
    } finally {
      chmodSync(path.join(root, sessions), 0o700)
    }
    // A home with no conversations yet is fine.
    assert.doesNotThrow(() => deleteAgentCredentials('pi', path.join(root, 'missing')))
  },
)

test('OpenCode loses every provider login and its Bedrock key and OpenRouter entry, and keeps the rest', (t) => {
  const config = '.config/opencode/opencode.json'
  const { root, left, json } = home(t, {
    '.local/share/opencode/auth.json': '{"openai":{}}',
    '.local/share/opencode/storage/session.json': '{}',
    [config]: JSON.stringify({
      model: 'amazon-bedrock/claude',
      provider: {
        'amazon-bedrock': {
          options: { region: 'us-east-1', accessKeyId: 'AKIA', secretAccessKey: 's' },
        },
        openrouter: { options: { apiKey: 'sk-or-v1-gift' } },
      },
    }),
  })

  deleteAgentCredentials('opencode', root)
  assert.deepEqual(left(), ['.local/share/opencode/storage/session.json', config])
  assert.deepEqual(json(config), {
    model: 'amazon-bedrock/claude',
    provider: {
      'amazon-bedrock': { options: { region: 'us-east-1' } },
    },
  })
})

test('a reset of OpenCode also clears its data in the gateway home beside it', (t) => {
  const gateway = 'openab-home-opencode/.local/share/opencode'
  const { root, left } = home(t, {
    [`${gateway}/auth.json`]: '{}',
    [`${gateway}/opencode.db-wal`]: '',
    'openab-home-opencode/.openab/thread_map.json': '{}',
    'opencode-home/keep': '',
  })

  deleteAgentCredentials('opencode', path.join(root, 'opencode-home'))
  assert.deepEqual(left(), ['openab-home-opencode/.openab/thread_map.json', 'opencode-home/keep'])
})

test('a config that is not plain JSON, or holds no credential, is left as it is', (t) => {
  const commented = '{\n  // mine\n  "provider": {}\n}\n'
  const plain = '{"theme":"dark"}'
  const { root, left } = home(t, {
    '.config/opencode/opencode.json': commented,
    'settings.json': plain,
  })

  deleteAgentCredentials('opencode', root)
  deleteAgentCredentials('claude-code', root)
  assert.equal(left().length, 2)
  assert.equal(readFileSync(path.join(root, '.config/opencode/opencode.json'), 'utf8'), commented)
  assert.equal(readFileSync(path.join(root, 'settings.json'), 'utf8'), plain)
})

test('deleting from an empty or missing home succeeds, and so does doing it again', (t) => {
  const { root } = home(t, {})

  for (const provider of ['claude-code', 'codex', 'grok', 'opencode'] as const) {
    deleteAgentCredentials(provider, root)
    deleteAgentCredentials(provider, path.join(root, 'missing'))
  }
  assert.equal(existsSync(path.join(root, 'missing')), false)
})

test('Antigravity loses its token and saved provider files; its conversations stay', (t) => {
  const { root, left } = home(t, {
    '.gemini/antigravity-cli/antigravity-oauth-token': 'token',
    '.nuphos/antigravity-provider.json': '{}',
    '.nuphos/antigravity-adc.json': '{}',
    '.gemini/antigravity-cli/conversation_summaries.db': 'chat',
  })

  deleteAgentCredentials('antigravity', root)
  assert.deepEqual(left(), ['.gemini/antigravity-cli/conversation_summaries.db'])
})

test('a reset of OpenCode passes only on a list it read empty, or a 1.x CLI without one', async () => {
  const asked: string[] = []
  const answering = (connected: boolean | undefined, cli: object | Error) =>
    ({
      userEnv: async () => ({}),
      probeCli: async (provider: string, _env: unknown, home: string | undefined) => {
        asked.push(`${provider} ${String(home)}`)
        if (cli instanceof Error) throw cli

        return cli
      },
      logout: async () => connected,
    }) as unknown as Parameters<typeof credentialsLeft>[2]
  const left = async (
    connected: boolean | undefined,
    cli: object | Error = { installed: true, version: '2.0.1', loggedIn: true },
    provider: 'opencode' | 'codex' = 'opencode',
  ) => String(await credentialsLeft(provider, '/home/oc', answering(connected, cli)))

  // A 2.x database still holding a provider, as no file deletion reaches.
  assert.match(await left(true), /still holds provider credentials/)
  // OpenCode always reports itself signed in, to its free models: only the list decides.
  asked.length = 0
  assert.equal(await left(false), 'undefined')
  assert.deepEqual(asked, [])
  // A 2.x list that could not be read, or a probe that failed, proves nothing.
  for (const cli of [
    { installed: true, version: '2.0.1', loggedIn: true },
    { installed: true, loggedIn: true },
    new Error('probe failed'),
  ])
    assert.match(await left(undefined, cli), /could not read which providers/)
  // The published 2.x builds are versioned 0.0.0-beta-…: only a CLI that says 1 is a 1.x.
  assert.match(
    await left(undefined, { installed: true, version: '0.0.0-beta-19271', loggedIn: true }),
    /could not read which providers/,
  )
  // 1.x keeps no list: its login is the auth.json deleted above.
  assert.equal(
    await left(undefined, { installed: true, version: '1.19.5', loggedIn: true }),
    'undefined',
  )
  assert.equal(await left(undefined, { installed: false }), 'undefined')
  // Any other agent is asked in its home whether a sign-in is left, a key from the computer say.
  asked.length = 0
  assert.match(
    await left(true, { installed: true, loggedIn: true }, 'codex'),
    /still signed in, for example with an API key/,
  )
  assert.deepEqual(asked, ['codex /home/oc'])
  for (const cli of [
    { installed: true, loggedIn: false },
    { installed: true, loggedIn: null },
    { installed: false },
    new Error('probe failed'),
  ])
    assert.equal(await left(true, cli, 'codex'), 'undefined')
})

test('a reset of OpenCode logs out in the agent home, and a logout that fails proves nothing', async () => {
  const steps: string[] = []
  const deps = (logout: () => Promise<boolean | undefined>) =>
    ({
      userEnv: async () => ({ PATH: '/bin' }),
      probeCli: async () => {
        steps.push('check')

        return { installed: true, version: '2.3.0', loggedIn: true }
      },
      logout: async (env: NodeJS.ProcessEnv, home: string) => {
        steps.push(`logout ${String(env.PATH)} ${home}`)

        return logout()
      },
    }) as unknown as Parameters<typeof credentialsLeft>[2]

  assert.equal(
    await credentialsLeft(
      'opencode',
      '/home/oc',
      deps(async () => false),
    ),
    undefined,
  )
  assert.deepEqual(steps, ['logout /bin /home/oc'])
  steps.length = 0
  assert.match(
    String(
      await credentialsLeft(
        'opencode',
        '/home/oc',
        deps(() => Promise.reject(new Error('no server'))),
      ),
    ),
    /could not read which providers/,
  )
  assert.deepEqual(steps, ['logout /bin /home/oc', 'check'])
  steps.length = 0
  await credentialsLeft(
    'codex',
    '/home/cx',
    deps(async () => true),
  )
  // Only OpenCode is logged out; another agent is only checked.
  assert.deepEqual(steps, ['check'])
})

test('signing MiniMax Code out removes the login of both regions and keeps the terminal’s', (t) => {
  const own = home(t, {})
  const owner = path.join(own.root, 'owner')
  const files = [
    '.minimax/auth/prod/en/mcode-public/auth-state.json',
    '.minimax/auth/prod/en/mcode-public/auth.json',
    '.minimax/auth/prod/cn/mcode-public/auth-state.json',
    '.minimax/auth/prod/cn/mcode-public/auth.json',
    '.minimax/preferences/mcode-region.json',
  ]

  for (const file of files) {
    const target = path.join(owner, file)

    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, '{"status":"authenticated"}')
    mkdirSync(path.dirname(path.join(own.root, 'agent', file)), { recursive: true })
    writeFileSync(path.join(own.root, 'agent', file), '{"status":"authenticated"}')
  }
  deleteAgentCredentials('minimax', path.join(own.root, 'agent'))
  for (const file of files) {
    assert.equal(existsSync(path.join(own.root, 'agent', file)), false)
    assert.equal(readFileSync(path.join(owner, file), 'utf8'), '{"status":"authenticated"}')
  }
})

test('signing out leaves alone what a linked folder in the agent’s home points at', (t) => {
  const own = home(t, {})
  const agent = path.join(own.root, 'agent')
  const cases = [
    ['dsh', '.dsh', '.dsh/.credentials.yaml', 'version: 1\n'],
    ['grok', '.grok', '.grok/auth.json', '{}'],
    ['pi', '.pi', '.pi/agent/auth.json', '{}'],
    ['opencode', '.config', '.config/opencode/opencode.json', '{"provider":{"openrouter":{}}}'],
  ] as const

  mkdirSync(agent)
  for (const [provider, folder, file, contents] of cases) {
    const target = path.join(own.root, 'owner', file)

    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, contents)
    symlinkSync(path.join(own.root, 'owner', folder), path.join(agent, folder), 'junction')
    deleteAgentCredentials(provider, agent)
    assert.equal(readFileSync(target, 'utf8'), contents, provider)
  }
})

test('signing OpenCode out leaves alone a linked gateway data folder', (t) => {
  const own = home(t, { 'owner/.local/share/opencode/auth.json': '{}' })
  const agent = path.join(own.root, 'agent')

  mkdirSync(agent)
  symlinkSync(path.join(own.root, 'owner'), path.join(own.root, 'openab-home-opencode'), 'junction')
  deleteAgentCredentials('opencode', agent)
  assert.deepEqual(own.left(), ['owner/.local/share/opencode/auth.json'])
})

test('a login behind a linked OpenCode folder fails the reset until it is signed out', async (t) => {
  for (const [folder, file, signedIn, signedOut] of [
    ['.local', '.local/share/opencode/auth.json', '{"openai":{}}', '{}'],
    ['.local', '.local/share/opencode/opencode.db', '', ''],
    [
      '.config',
      '.config/opencode/opencode.json',
      '{"provider":{"openrouter":{}}}',
      '{"model":"a"}',
    ],
  ] as const) {
    const own = home(t, { [`owner/${file}`]: signedIn })
    const agent = path.join(own.root, 'agent')
    let connected = file.endsWith('.db')
    const reset = () => {
      deleteAgentCredentials('opencode', agent)

      return credentialsLeft('opencode', agent, {
        userEnv: async () => ({}),
        probeCli: async () => ({ installed: true, version: '1.19.6' }) as never,
        logout: async (_env, _home, listOnly) => {
          assert.equal(listOnly, folder === '.local', 'no logout through a linked data folder')

          return connected
        },
      })
    }

    mkdirSync(agent)
    symlinkSync(path.join(own.root, 'owner', folder), path.join(agent, folder), 'junction')
    assert.match((await reset())?.message ?? '', /is a link/, file)

    // Signed out where the link points, as the error asks.
    writeFileSync(path.join(own.root, 'owner', file), signedOut)
    connected = false
    assert.equal(await reset(), undefined, file)
  }
})

test('signing out leaves alone conversation homes reached through a link', (t) => {
  const own = home(t, { 'owner/session-homes/one/.grok/auth.json': '{}' })
  const agent = path.join(own.root, 'agent')

  mkdirSync(agent)
  symlinkSync(path.join(own.root, 'owner'), path.join(agent, '.nuphos'), 'junction')
  deleteAgentCredentials('grok', agent)
  assert.deepEqual(own.left(), ['owner/session-homes/one/.grok/auth.json'])
})
