// A model provider of the user's own (a gateway, a proxy, another vendor's compatible API) for
// this computer's Claude Code, Codex, OpenCode and Antigravity, wired the way each CLI already
// supports one.
// The base URL and model ids are kept in a file; the key only in the OS credential store, and it
// reaches the agent only through process environments, never a file Nuphos writes.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { googleCloudEnv, parseGoogleCloud } from './custom-provider-antigravity.ts'
import { CODEX_KEY_ENV, prepareCodexCatalog } from './custom-provider-codex.ts'

import type { GoogleCloud } from './custom-provider-antigravity.ts'
import type { LocalAgentProvider } from './providers.ts'

export type CustomProviderAgent = 'claude-code' | 'codex' | 'opencode' | 'antigravity'
/** `azure`: an Azure OpenAI resource, at `https://<resource>.openai.azure.com`; not Claude Code's. */
export type CustomProvider = { baseUrl: string; models: string[]; type?: 'azure' } | GoogleCloud

/** What a launch needs: the key in the CLI's own variable, and the models to report. */
export type CustomProviderLaunch = { models: string[]; env: Record<string, string> }

/**
 * Where the keys are kept: the OS credential store in the app (`keychainFor` in
 * auth/token-store.ts). Only its shape is named here, so code that reaches this module, the
 * backend's tests among it, never needs the store's native module.
 */
export type KeyStore = {
  get: (account: string) => Promise<string | null>
  set: (account: string, key: string) => Promise<void>
  delete: (account: string) => Promise<unknown>
}

/** The credential store's service the keys are kept under, one item per account and agent. */
export const PROVIDER_KEYCHAIN_SERVICE = 'ai.nuphos.desktop.provider'

/** Claude Code's gateway token, the variables Codex's and OpenCode's configs name, and agy's. */
export const PROVIDER_KEY_ENV: Record<CustomProviderAgent, string> = {
  'claude-code': 'ANTHROPIC_AUTH_TOKEN',
  codex: CODEX_KEY_ENV,
  opencode: 'NUPHOS_OPENCODE_PROVIDER_KEY',
  antigravity: 'GEMINI_API_KEY',
}

/** OpenCode's provider of OpenAI's shape, which prefixes its model ids; Azure's is `azure`. */
export const OPENCODE_PROVIDER_ID = 'nuphos-custom'
export const opencodeModel = (provider: CustomProvider, id: string) =>
  `${provider.type === 'azure' ? 'azure' : OPENCODE_PROVIDER_ID}/${id}`

const FILE = 'custom-providers.json'
/** As long as the backend passes on (instance-answers.ts). */
const MAX_URL = 4096
const MAX_MODELS = 50
const MODEL_ID = /^[\w.:/@[\]-]{1,200}$/u
const AZURE = /^https:\/\/[a-z0-9][a-z0-9-]{1,62}\.openai\.azure\.com$/iu
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
// A pasted endpoint URL: each CLI appends its own. Matched in the path only, not a host or query.
const ENDPOINT = /^([^/]+\/\/[^/?#]+(?:\/[^/?#]*)*?)\/(?:chat\/completions|responses)\/*$/u

export const isAgent = (provider: unknown): provider is CustomProviderAgent =>
  typeof provider === 'string' && Object.hasOwn(PROVIDER_KEY_ENV, provider)

/**
 * The key's item, one per runtime, named after the directory the provider is saved in:
 * `users/<userId>` for this computer's own agent, `instances/<id>/users/<userId>` for an added one.
 */
export function providerAccount(userDir: string, provider: CustomProviderAgent): string {
  const userId = path.basename(userDir)
  const runtime = path.dirname(path.dirname(userDir))
  const added = path.basename(path.dirname(runtime)) === 'instances'

  return added ? `${userId}:${provider}:${path.basename(runtime)}` : `${userId}:${provider}`
}

/** HTTPS, or plain HTTP to a gateway on this computer; never credentials in the URL. */
export function parseCustomProvider(
  value: unknown,
  provider?: CustomProviderAgent,
): CustomProvider {
  const { baseUrl, models, type } = (value ?? {}) as Record<string, unknown>

  if (provider === 'antigravity' && type === 'google-cloud') return parseGoogleCloud(value)
  const azure = (provider === 'codex' || provider === 'opencode') && type === 'azure'
  let url: URL

  try {
    url = new URL(typeof baseUrl === 'string' && baseUrl.length <= MAX_URL ? baseUrl.trim() : '')
  } catch {
    throw new Error('Enter the base URL, starting with https://.')
  }
  if (
    !(url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))) ||
    url.username ||
    url.password
  )
    throw new Error('The base URL must use https://, or http:// to localhost.')
  if (azure && !AZURE.test(url.origin))
    throw new Error('Enter only the resource name, such as acme-openai, not the full URL.')
  const ids = [
    ...new Set(
      (Array.isArray(models) ? models : []).map((id) => (typeof id === 'string' ? id.trim() : '')),
    ),
  ].filter(Boolean)

  if (ids.length > MAX_MODELS || ids.some((id) => !MODEL_ID.test(id)))
    throw new Error('Enter up to 50 model IDs, one per line, without spaces.')
  // OpenCode has no model of its own to fall back on, and Azure runs only the deployments named.
  if ((provider === 'opencode' || azure) && ids.length === 0)
    throw new Error(azure ? 'Enter at least one deployment name.' : 'Enter at least one model ID.')

  return azure
    ? { baseUrl: url.origin, models: ids, type: 'azure' }
    : { baseUrl: (baseUrl as string).trim().replace(ENDPOINT, '$1'), models: ids }
}

export function readCustomProviders(
  userDir: string,
): Partial<Record<CustomProviderAgent, CustomProvider>> {
  try {
    const saved = JSON.parse(readFileSync(path.join(userDir, FILE), 'utf8')) as Record<
      string,
      unknown
    >

    return Object.fromEntries(
      Object.entries(saved).flatMap(([provider, value]) => {
        try {
          return isAgent(provider) ? [[provider, parseCustomProvider(value, provider)]] : []
        } catch {
          return []
        }
      }),
    )
  } catch {
    return {}
  }
}

export function writeCustomProvider(
  userDir: string,
  provider: CustomProviderAgent,
  value: CustomProvider | null,
): void {
  const { [provider]: _previous, ...others } = readCustomProviders(userDir)
  const saved = value ? { ...others, [provider]: value } : others

  mkdirSync(userDir, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(userDir, FILE), `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 })
}

/** A gateway of OpenAI's shape on this computer may need no key at all. */
export const keyOptional = (provider: CustomProviderAgent, parsed: CustomProvider) =>
  provider === 'opencode' && !parsed.type && LOOPBACK.has(new URL(parsed.baseUrl).hostname)

/**
 * The saved provider of the agent with this home, and its key; undefined without a provider.
 * Rejects when the key cannot be read, so the agent never starts without it. Given the CLI
 * that will run, Codex's catalog of the provider's models is written first.
 */
export async function customProviderLaunch(
  store: KeyStore,
  provider: LocalAgentProvider,
  agentHome: string,
  run?: { cliPath: string; env: NodeJS.ProcessEnv },
): Promise<CustomProviderLaunch | undefined> {
  // A home sits in its account's directory, `users/<userId>`, beside the saved providers.
  const dir = path.dirname(agentHome)
  const saved = isAgent(provider) ? readCustomProviders(dir)[provider] : undefined

  if (!saved || !isAgent(provider)) return
  if (saved.type === 'google-cloud') return { models: [], env: googleCloudEnv(saved) }
  const key = await store.get(providerAccount(dir, provider))

  if (!key && !keyOptional(provider, saved))
    throw new Error('The custom provider’s API key is missing. Enter it again.')
  if (run && provider === 'codex') await prepareCodexCatalog(agentHome, run.cliPath, run.env, saved)

  return {
    // OpenCode names a model by its provider too, as its config does (custom-provider-opencode.ts).
    models:
      provider === 'opencode' ? saved.models.map((id) => opencodeModel(saved, id)) : saved.models,
    env: {
      ...(key ? { [PROVIDER_KEY_ENV[provider]]: key } : {}),
      ...(provider === 'antigravity' ? { GOOGLE_GEMINI_BASE_URL: saved.baseUrl } : {}),
    },
  }
}

/**
 * Claude Code's own gateway settings, whose `availableModels` lists exactly the given ids;
 * undefined without a provider. They replace an API-key sign-in's key, which would otherwise
 * go to the gateway as well.
 */
export function claudeProviderSettings(userDir: string) {
  const provider = readCustomProviders(userDir)['claude-code']

  if (!provider) return

  return {
    env: { ANTHROPIC_BASE_URL: provider.baseUrl },
    ...(provider.models.length > 0
      ? { availableModels: provider.models, model: provider.models[0] }
      : {}),
  }
}
