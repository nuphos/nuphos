import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { prepareAgentHome } from './agent-home.ts'
import { antigravitySettings } from './custom-provider-antigravity.ts'
import { openabConfigToml, openabEnv } from './config.ts'
import {
  CLAUDE_PROVIDER_ENV,
  CODEX_PROVIDER_ENV,
  GEMINI_PROVIDER_ENV,
  hostProviderEnv,
  VERTEX_PROVIDER_ENV,
  withHostProvider,
} from './host-provider.ts'

import type { LocalRuntimeLaunch } from './config.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'
import type { OpenabProcessOptions } from './openab-process.ts'

const bedrock = {
  PATH: '/usr/bin',
  CLAUDE_CODE_USE_BEDROCK: '1',
  AWS_REGION: 'us-east-1',
  AWS_BEARER_TOKEN_BEDROCK: 'bedrock-secret',
  OPENAI_BASE_URL: 'https://res.openai.azure.com/openai/v1',
  OPENAI_API_KEY: 'azure-secret',
  UNRELATED_TOKEN: 'other-secret',
}
const unset = { PATH: '/usr/bin', UNRELATED_TOKEN: 'other-secret' }
const secrets = /bedrock-secret|azure-secret|other-secret/u
const signedOut = { installed: true as const, path: '/bin/agent', loggedIn: false }
const adapter = { entry: '/b/a.js', bridge: '/b/bridge.mjs', version: 'v' }

/** The deps a host passes, recording what each agent's openab is started with. */
function hostDeps(env: NodeJS.ProcessEnv) {
  const started: (Record<string, string> | undefined)[] = []
  const printed: string[] = []
  const base = {
    probeCli: () => Promise.resolve(signedOut),
    prepareAgentHome,
    createProcess: () => ({
      start: (options: OpenabProcessOptions) => {
        started.push(options.secretEnv)

        return Promise.resolve({ port: 1, authKey: 'k', controlKey: 'c' })
      },
      stop: () => Promise.resolve(),
      onExit: () => () => undefined,
    }),
  } as unknown as LocalRuntimeControllerDeps
  const deps = withHostProvider(env, base, (line) => printed.push(line))

  return { base, deps, started, printed }
}

function launch(secretEnv: Record<string, string> | undefined): LocalRuntimeLaunch {
  return {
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
    env: bedrock,
    ...(secretEnv ? { secretEnv } : {}),
  }
}

test('each agent gets only its own provider variables, and only those that are set', () => {
  assert.deepEqual(hostProviderEnv('claude-code', bedrock), {
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_REGION: 'us-east-1',
    AWS_BEARER_TOKEN_BEDROCK: 'bedrock-secret',
  })
  assert.deepEqual(hostProviderEnv('codex', bedrock), { NUPHOS_CODEX_PROVIDER_KEY: 'azure-secret' })
  assert.deepEqual(hostProviderEnv('opencode', bedrock), {})
  assert.deepEqual(hostProviderEnv('claude-code', { PATH: '/usr/bin', AWS_REGION: ' ' }), {})
  assert.deepEqual(hostProviderEnv('codex', { OPENAI_BASE_URL: 'https://x.example' }), {})
})

test('the values reach openab by name; its config file never holds them', async () => {
  const { deps, started } = hostDeps(bedrock)
  const options = { provider: 'claude-code', agentHome: '/h', env: {} } as OpenabProcessOptions

  await deps.createProcess().start(options)
  const toml = openabConfigToml(launch(started[0]))

  assert.equal(openabEnv(launch(started[0])).AWS_BEARER_TOKEN_BEDROCK, 'bedrock-secret')
  assert.match(toml, /^inherit_env = \[.*"AWS_BEARER_TOKEN_BEDROCK".*\]$/mu)
  assert.doesNotMatch(toml, secrets)
})

test('without provider variables nothing changes and nothing is printed', () => {
  const { base, deps, printed } = hostDeps(unset)

  assert.equal(deps, base)
  assert.deepEqual(printed, [])
})

test('the host provider stands in for the sign-in, named without its secrets', async () => {
  const { deps, printed } = hostDeps(bedrock)

  assert.deepEqual(await deps.probeCli('claude-code', {}, '/h'), {
    ...signedOut,
    loggedIn: true,
    customProvider: 'Amazon Bedrock',
  })
  assert.deepEqual(await deps.probeCli('codex', {}, '/h'), {
    ...signedOut,
    loggedIn: true,
    customProvider: 'res.openai.azure.com',
  })
  assert.deepEqual(await deps.probeCli('opencode', {}, '/h'), signedOut)
  assert.equal(printed.length, 1)
  assert.match(printed[0] ?? '', /AWS_BEARER_TOKEN_BEDROCK.*\n.*OPENAI_API_KEY/u)
  assert.doesNotMatch(printed[0] ?? '', secrets)
})

test("a Claude account's token is passed on and named after an API key or a gateway", async () => {
  const token = { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret' }

  assert.deepEqual(hostProviderEnv('claude-code', token), token)
  for (const [env, customProvider] of [
    [token, 'Claude account'],
    [{ ...token, ANTHROPIC_API_KEY: 'k' }, 'Anthropic API'],
    [{ ...token, CLAUDE_CODE_USE_BEDROCK: '1' }, 'Amazon Bedrock'],
  ] as const) {
    const { deps, printed } = hostDeps(env)

    assert.deepEqual(await deps.probeCli('claude-code', {}, '/h'), {
      ...signedOut,
      loggedIn: true,
      customProvider,
    })
    assert.doesNotMatch(printed[0] ?? '', /oauth-secret/u)
    // Only the account gives way to what the agent has itself, and the line says so.
    assert.equal(
      /unless it has its own key or gateway/u.test(printed[0] ?? ''),
      customProvider === 'Claude account',
    )
  }
})

test('a key saved for the agent is used alone, without any of the host variables', async (context) => {
  const home = mkdtempSync(path.join(tmpdir(), 'own-key-'))

  context.after(() => rmSync(home, { recursive: true, force: true }))
  writeFileSync(path.join(home, 'settings.json'), '{"env":{"ANTHROPIC_API_KEY":"own-key"}}')
  const address = { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_MODEL: 'host-model' }

  for (const env of [
    { ...address, ANTHROPIC_API_KEY: 'host-key' },
    { ...address, ANTHROPIC_AUTH_TOKEN: 'host-token' },
    bedrock,
  ]) {
    const { deps, started, printed } = hostDeps(env)

    await deps.createProcess().start({ provider: 'claude-code', env: {}, agentHome: home } as never)
    assert.deepEqual(started, [undefined])
    assert.deepEqual(await deps.probeCli('claude-code', {}, home), signedOut)
    assert.match(printed[0] ?? '', /unless it has its own key/u)
  }
})

test('an agent signed in with a token shared through the Vault gets none of it', async () => {
  const { deps, started } = hostDeps(bedrock)
  const shared: NodeJS.ProcessEnv = { NUPHOS_VAULT_SOCKET: '/s', NUPHOS_VAULT_KEY: 'k' }
  const options = { provider: 'claude-code', agentHome: '/h', env: shared } as OpenabProcessOptions

  await deps.createProcess().start(options)
  assert.deepEqual(started, [undefined])
  assert.deepEqual(await deps.probeCli('claude-code', shared, '/h'), signedOut)
})

test('a provider saved in Nuphos is used instead of the host’s own', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'host-provider-'))
  const agentHome = path.join(dir, 'codex-home')
  const { deps, started } = hostDeps(bedrock)

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(agentHome)
  writeFileSync(
    path.join(dir, 'custom-providers.json'),
    JSON.stringify({ codex: { baseUrl: 'https://gw.example/v1', models: [] } }),
  )
  deps.prepareAgentHome('codex', dir, dir, { CODEX_HOME: path.join(dir, 'owner') })
  assert.doesNotMatch(
    readFileSync(path.join(agentHome, 'config.toml'), 'utf8'),
    /res\.openai\.azure\.com/u,
  )
  assert.deepEqual(await deps.probeCli('codex', {}, agentHome), signedOut)
  await deps
    .createProcess()
    .start({ provider: 'codex', agentHome, env: {} } as OpenabProcessOptions)
  assert.deepEqual(started, [undefined])
  // Another agent with none saved keeps the host's.
  assert.deepEqual(await deps.probeCli('claude-code', {}, path.join(dir, 'claude-home')), {
    ...signedOut,
    loggedIn: true,
    customProvider: 'Amazon Bedrock',
  })
})

test("a Claude Code provider saved in Nuphos never gets the host's account token", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'host-provider-'))
  const agentHome = path.join(dir, 'claude-home')
  const { deps, started } = hostDeps({ CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret' })
  const secretEnv: Record<string, string> = { ANTHROPIC_AUTH_TOKEN: 'saved-key' }

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(
    path.join(dir, 'custom-providers.json'),
    JSON.stringify({ 'claude-code': { baseUrl: 'https://gw.example', models: [] } }),
  )
  assert.deepEqual(await deps.probeCli('claude-code', {}, agentHome), signedOut)
  await deps
    .createProcess()
    .start({ provider: 'claude-code', agentHome, env: {}, secretEnv } as OpenabProcessOptions)
  assert.deepEqual(started, [secretEnv])
})

test('Codex gets the endpoint as its provider entry, which goes with the variables', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'host-provider-'))
  const config = path.join(dir, 'codex-home', 'config.toml')
  const runtimeEnv = { CODEX_HOME: path.join(dir, 'owner') }

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  hostDeps(bedrock).deps.prepareAgentHome('codex', dir, dir, runtimeEnv)
  assert.match(
    readFileSync(config, 'utf8'),
    /base_url = "https:\/\/res\.openai\.azure\.com\/openai\/v1", env_key = "NUPHOS_CODEX_PROVIDER_KEY"/u,
  )
  assert.doesNotMatch(readFileSync(config, 'utf8'), secrets)
  hostDeps(unset).deps.prepareAgentHome('codex', dir, dir, runtimeEnv)
  assert.doesNotMatch(readFileSync(config, 'utf8'), /model_provider/u)
})

test('the CLI service forwards exactly the variables the host reads', () => {
  const service = readFileSync(
    path.join(import.meta.dirname, '../../../../cli/src/service.rs'),
    'utf8',
  )
  const list = /const PROVIDER: \[&str; \d+\] = \[([^\]]*)\]/u.exec(service)?.[1] ?? ''

  const all = [CLAUDE_PROVIDER_ENV, CODEX_PROVIDER_ENV, VERTEX_PROVIDER_ENV, GEMINI_PROVIDER_ENV]

  assert.deepEqual(
    [...list.matchAll(/"(\w+)"/gu)].map(([, name]) => name).sort(),
    [...new Set(all.flat())].sort(),
  )
})

const gemini = {
  PATH: '/usr/bin',
  GEMINI_API_KEY: 'gemini-secret',
  GOOGLE_GEMINI_BASE_URL: 'https://gateway.example/gemini',
  GOOGLE_CLOUD_PROJECT: 'unused-project',
}
const vertex = {
  PATH: '/usr/bin',
  AGY_ADC_AUTH: 'true',
  GOOGLE_CLOUD_PROJECT: 'my-project',
  GOOGLE_CLOUD_LOCATION: 'global',
  GOOGLE_APPLICATION_CREDENTIALS: '/keys/agent.json',
  GEMINI_API_KEY: 'gemini-secret',
}

test('Antigravity gets Vertex AI or the Gemini API, never both', async () => {
  assert.deepEqual(hostProviderEnv('antigravity', gemini), {
    GEMINI_API_KEY: 'gemini-secret',
    GOOGLE_GEMINI_BASE_URL: 'https://gateway.example/gemini',
  })
  assert.deepEqual(hostProviderEnv('antigravity', vertex), {
    AGY_ADC_AUTH: 'true',
    GOOGLE_CLOUD_PROJECT: 'my-project',
    GOOGLE_CLOUD_LOCATION: 'global',
    GOOGLE_APPLICATION_CREDENTIALS: '/keys/agent.json',
  })
  // A Go boolean that is false, as `agy` reads it, leaves the Gemini API.
  assert.deepEqual(Object.keys(hostProviderEnv('antigravity', { ...vertex, AGY_ADC_AUTH: '0' })), [
    'GEMINI_API_KEY',
  ])
  assert.deepEqual(hostProviderEnv('antigravity', { GOOGLE_GEMINI_BASE_URL: 'https://x' }), {})
  assert.deepEqual(hostProviderEnv('claude-code', gemini), {})

  for (const [env, customProvider] of [
    [gemini, 'gateway.example'],
    [vertex, 'Google Vertex AI'],
    [{ GEMINI_API_KEY: 'k' }, 'Gemini API'],
  ] as const)
    assert.deepEqual(await hostDeps(env).deps.probeCli('antigravity', {}, '/h'), {
      ...signedOut,
      loggedIn: true,
      customProvider,
    })
  const { printed } = hostDeps(vertex)

  assert.match(
    printed[0] ?? '',
    /antigravity: Google Vertex AI \(AGY_ADC_AUTH, GOOGLE_APPLICATION_CREDENTIALS, GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION\)/u,
  )
  assert.doesNotMatch(printed[0] ?? '', /gemini-secret|agent\.json/u)
})

test("Vertex AI falls back to gcloud's Application Default Credentials of this computer", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'host-provider-'))
  const file = path.join(dir, 'application_default_credentials.json')
  const { GOOGLE_APPLICATION_CREDENTIALS: _set, ...adc } = vertex

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(
    hostProviderEnv('antigravity', { ...adc, CLOUDSDK_CONFIG: dir }).GOOGLE_APPLICATION_CREDENTIALS,
    undefined,
  )
  writeFileSync(file, '{}')
  assert.equal(
    hostProviderEnv('antigravity', { ...adc, CLOUDSDK_CONFIG: dir }).GOOGLE_APPLICATION_CREDENTIALS,
    file,
  )
  assert.equal(
    hostProviderEnv('antigravity', { ...vertex, CLOUDSDK_CONFIG: dir })
      .GOOGLE_APPLICATION_CREDENTIALS,
    '/keys/agent.json',
  )
})

test('an Antigravity home is switched to the Gemini API with a key, and back for Vertex AI', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'host-provider-'))
  const runtimeEnv = { HOME: dir }

  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = hostDeps(gemini).deps.prepareAgentHome('antigravity', dir, dir, runtimeEnv) ?? ''
  const settings = () => readFileSync(antigravitySettings(home), 'utf8')

  assert.deepEqual(JSON.parse(settings()), { modelProvider: 'gemini' })
  assert.doesNotMatch(settings(), /secret|gateway/u)
  hostDeps(vertex).deps.prepareAgentHome('antigravity', dir, dir, runtimeEnv)
  assert.deepEqual(JSON.parse(settings()), {})
})
