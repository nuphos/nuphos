import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { prepareAgentHome } from './agent-home.ts'
import { LocalRuntimeController } from './controller.ts'
import { OWN_SIGN_IN_PROVIDERS, ownerLoginFiles } from './owner-login.ts'
import { homeLogin } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'

/** A made-up login, in the shape the CLIs whose file is read, not just found, write it. */
const LOGIN: Partial<Record<LocalAgentProvider, string>> = {
  dsh: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: made-up\n',
  hermes: '{"credential_pool":{"openrouter":[{"made":"up"}]}}',
  minimax: '{"status":"authenticated"}',
}

/** Where the sign-in is, from the root below. Claude Code has one of its own, beside no terminal link. */
const loginFiles = (provider: LocalAgentProvider) => {
  if (provider === 'claude-code') return ['users/alice/claude-home/.credentials.json']
  if (provider === 'codex') return ['home/.codex/auth.json']

  return ownerLoginFiles(provider).map((file) => path.join('home', file))
}

/**
 * The agents the host lets "+" offer, on a computer that already keeps its list of them.
 * Their homes are made, linked and read for a sign-in file as they really are.
 */
async function adoptable(
  t: { after: (fn: () => unknown) => void },
  provider: LocalAgentProvider,
  login: 'file' | 'keychain' | 'none',
  listed: LocalAgentProvider[] = [],
) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-adoptable-'))
  const home = path.join(root, 'home')
  const user = path.join(root, 'users', 'alice')

  mkdirSync(user, { recursive: true })
  writeFileSync(path.join(user, 'agents.json'), JSON.stringify({ agents: listed }))
  for (const file of loginFiles(provider)) {
    // A CLI that keeps its login in the keychain still has its directory, without that file.
    if (login !== 'none') mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    if (login === 'file') writeFileSync(path.join(root, file), LOGIN[provider] ?? '{"made":"up"}')
  }
  const adapter = { entry: '/mock/adapter', bridge: '/mock/bridge', version: '1' }
  const deps: LocalRuntimeControllerDeps = {
    bundle: () => ({
      root: '/mock',
      openab: '/mock/openab',
      adapters: Object.fromEntries(LOCAL_AGENT_PROVIDERS.map((name) => [name, adapter])),
    }),
    dataDir: () => root,
    nodeExecPath: '/mock/node',
    backendUrl: 'https://example.test',
    userEnv: async () => ({ PATH: '/mock', HOME: home }),
    // OpenCode, Antigravity and Oh My Pi report for themselves: say they are signed in.
    probeCli: async (name, _env, agentHome = '/nowhere') => ({
      installed: true,
      path: `/mock/${name}`,
      loggedIn:
        name === 'claude-code' || name === 'codex'
          ? existsSync(path.join(agentHome, name === 'codex' ? 'auth.json' : '.credentials.json'))
          : ((await homeLogin(name, agentHome)) ?? true),
    }),
    readUsage: async () => undefined,
    readCliCache: () => ({}),
    writeCliCache() {},
    prepareAgentHome,
    registerDevice: async () => {},
    probeModels: async () => ({ models: [], defaultModel: '', controls: {} }),
    createProcess: () => ({
      start: async () => ({ port: 1, authKey: 'mock', controlKey: 'mock' }),
      stop: async () => {},
      onExit: () => () => {},
    }),
    createTunnel: () => ({ start() {}, stop() {}, sendStatus() {}, reconnectNow() {} }),
  }
  const controller = new LocalRuntimeController(deps)

  t.after(async () => {
    await controller.shutdown()
    rmSync(root, { recursive: true, force: true })
  })
  await controller.setUser('alice')

  const { agents } = controller.state()

  return LOCAL_AGENT_PROVIDERS.filter((name) => agents[name].adoptable)
}

for (const provider of OWN_SIGN_IN_PROVIDERS) {
  test(`${provider}: "+" may offer the computer's sign-in only when there is one no agent here has (#8753)`, async (t) => {
    assert.deepEqual(await adoptable(t, provider, 'file'), [provider], 'its sign-in file is there')
    assert.deepEqual(await adoptable(t, provider, 'none'), [], 'not signed in')
    assert.deepEqual(await adoptable(t, provider, 'keychain'), [], 'no file, so nothing to link')
    assert.deepEqual(await adoptable(t, provider, 'file', [provider]), [], 'already listed')
  })
}
