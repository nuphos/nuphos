import assert from 'node:assert/strict'
import test from 'node:test'

import { instanceControllerDeps } from './instance-deps.ts'

import type { AgentCliStatus, LocalAgentProvider } from './agent-cli.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'
import type { CliInstall } from './instance-deps.ts'

const missing = { installed: false } as AgentCliStatus
const present = { installed: true, loggedIn: false, path: '/bin/claude' } as AgentCliStatus

function added(
  installCli: NonNullable<LocalRuntimeControllerDeps['installCli']>,
  provider: LocalAgentProvider = 'claude-code',
) {
  let installed = false
  const seen: CliInstall[] = []
  const install: CliInstall = {}
  const deps = instanceControllerDeps(
    {
      probeCli: () => Promise.resolve(installed ? present : missing),
      userEnv: () => Promise.resolve({}),
      installCli: async (provider: LocalAgentProvider, env: NodeJS.ProcessEnv) => {
        await installCli(provider, env)
        installed = true
      },
    } as unknown as LocalRuntimeControllerDeps,
    'instance-dir',
    'u1',
    () => seen.push({ ...install }),
    install,
  )

  return { probe: () => deps.probeCli(provider, {}, undefined), install, seen }
}

test('an added agent whose CLI is missing installs it, says so meanwhile, and runs it', async () => {
  let calls = 0
  const { probe, seen } = added(() => {
    calls++

    return Promise.resolve()
  })

  assert.deepEqual(await probe(), present)
  assert.equal(calls, 1)
  assert.deepEqual(seen, [{ tried: true, installing: true }, { tried: true }])
})

test('an added agent of any kind but Antigravity installs its missing CLI', async () => {
  for (const kind of ['codex', 'pi', 'grok', 'hermes', 'opencode', 'dsh'] as const) {
    const asked: LocalAgentProvider[] = []
    const { probe } = added((provider) => {
      asked.push(provider)

      return Promise.resolve()
    }, kind)

    assert.deepEqual(await probe(), present)
    assert.deepEqual(asked, [kind])
  }
  // Antigravity comes only as a desktop app, so there is nothing to run.
  const { probe } = added(() => assert.fail('Antigravity has no installer'), 'antigravity')

  assert.deepEqual(await probe(), missing)
})

test('an install that fails twice is reported and not tried again', async () => {
  let calls = 0
  const { probe, install } = added(() => {
    calls++

    return Promise.reject(new Error('curl: (6) Could not resolve host: claude.ai'))
  })

  assert.deepEqual(await probe(), missing)
  assert.deepEqual(await probe(), missing)
  assert.equal(calls, 2)
  assert.equal(install.error, 'curl: (6) Could not resolve host: claude.ai')
})

test('an install that fails once is tried again', async () => {
  let calls = 0
  const { probe } = added(() =>
    ++calls === 1 ? Promise.reject(new Error('curl: (56) reset')) : Promise.resolve(),
  )

  assert.deepEqual(await probe(), present)
  assert.equal(calls, 2)
})

test('an agent this computer already had only probes', async () => {
  let calls = 0
  const deps = instanceControllerDeps(
    {
      probeCli: () => Promise.resolve(missing),
      installCli: () => {
        calls++

        return Promise.resolve()
      },
    } as unknown as LocalRuntimeControllerDeps,
    'instance-dir',
    'u1',
    () => {},
  )

  assert.deepEqual(await deps.probeCli('claude-code', {}, undefined), missing)
  assert.equal(calls, 0)
})

test('an install that succeeds but leaves the CLI unfound says so instead of staying silent', async () => {
  const install: CliInstall = {}
  const deps = instanceControllerDeps(
    {
      probeCli: () => Promise.resolve(missing),
      userEnv: () => Promise.resolve({}),
      installCli: () => Promise.resolve(),
    } as unknown as LocalRuntimeControllerDeps,
    'instance-dir',
    'u1',
    () => undefined,
    install,
  )

  assert.deepEqual(await deps.probeCli('codebuddy', { HOME: '/home/u' }, undefined), missing)
  assert.equal(
    install.error,
    process.platform === 'win32'
      ? 'CodeBuddy installed, but Nuphos could not find it.'
      : 'CodeBuddy installed, but Nuphos could not find it in /home/u/.local/bin.',
  )
})

test('an added Antigravity keeps its token in its own home, apart from the computer’s own sign-in', async () => {
  const deps = instanceControllerDeps(
    {
      userEnv: () => Promise.resolve({ HOME: '/home/me' }),
    } as unknown as LocalRuntimeControllerDeps,
    'instance-dir',
    'u1',
    () => undefined,
  )

  assert.equal((await deps.userEnv()).AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
})
