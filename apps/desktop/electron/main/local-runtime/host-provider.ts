// `nuphos agent`'s model provider: the operator's own environment variables, the ones each CLI
// already reads, passed on only when set. The values go into openab's environment and reach the
// agent by name (`inherit_env`), as a saved custom provider's key does, so no file or log Nuphos
// writes holds them. Desktop never reads these from a person's shell, which may hold keys meant
// for something else; it has its own custom provider setting.

import path from 'node:path'

import { applyAntigravityProvider, gcloudCredentials } from './custom-provider-antigravity.ts'
import { applyCodexProvider } from './custom-provider-codex.ts'
import { isAgent, PROVIDER_KEY_ENV, readCustomProviders } from './custom-provider.ts'
import { claudeEndpointEnv, hasClaudeCredential } from './owner-login.ts'

import type { LocalRuntimeControllerDeps } from './controller-types.ts'
import type { LocalAgentProvider } from './providers.ts'

/**
 * Claude Code's own variables: an Anthropic-compatible gateway, a Claude account's long-lived token
 * (`claude setup-token`), Bedrock, Vertex AI or Foundry.
 */
export const CLAUDE_PROVIDER_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'AWS_REGION',
  'AWS_PROFILE',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'CLOUD_ML_REGION',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_FOUNDRY_BASE_URL',
] as const

/**
 * Codex's: an OpenAI-compatible endpoint (Azure OpenAI's `/openai/v1` among them) and its key.
 * Codex reads no endpoint from its environment, so it gets the same `config.toml` provider entry
 * as Desktop's custom provider, whose key is `PROVIDER_KEY_ENV.codex`.
 */
export const CODEX_PROVIDER_ENV = ['OPENAI_BASE_URL', 'OPENAI_API_KEY'] as const

/**
 * Antigravity's: Vertex AI through Application Default Credentials, or else the Gemini API, or a
 * gateway serving it, with a key. The key also needs the switch in the agent's settings.json.
 */
export const VERTEX_PROVIDER_ENV = [
  'AGY_ADC_AUTH',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_QUOTA_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
] as const
export const GEMINI_PROVIDER_ENV = ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL'] as const

const OPENAI_API = 'https://api.openai.com/v1'
const set = (env: NodeJS.ProcessEnv, key: string) => env[key]?.trim() || undefined
const host = (url: string | undefined) => (url ? new URL(url).host : undefined)
/** As `agy` reads it, a Go boolean. */
const vertex = (env: NodeJS.ProcessEnv) => /^(1|t|true)$/iu.test(set(env, 'AGY_ADC_AUTH') ?? '')

/** The variables of the provider an agent uses, whether set or not. */
function providerVariables(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): readonly string[] {
  if (provider === 'claude-code') return CLAUDE_PROVIDER_ENV
  if (provider === 'codex') return CODEX_PROVIDER_ENV
  if (provider !== 'antigravity') return []

  return vertex(env) ? VERTEX_PROVIDER_ENV : set(env, 'GEMINI_API_KEY') ? GEMINI_PROVIDER_ENV : []
}

/** The variables this agent gets from the host; empty when none is set. */
export function hostProviderEnv(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  if (provider === 'codex') {
    const key = set(env, 'OPENAI_API_KEY')

    return key ? { [PROVIDER_KEY_ENV.codex]: key } : {}
  }
  const variables = Object.fromEntries(
    providerVariables(provider, env).flatMap((name) => {
      const value = set(env, name)

      return value ? [[name, value]] : []
    }),
  )
  const adc = vertex(env) && !variables.GOOGLE_APPLICATION_CREDENTIALS && gcloudCredentials(env)

  return adc ? { ...variables, GOOGLE_APPLICATION_CREDENTIALS: adc } : variables
}

/** Where the agent's requests go, shown in place of its sign-in; undefined without a provider. */
export function hostProviderName(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): string | undefined {
  try {
    if (provider === 'codex')
      return set(env, 'OPENAI_API_KEY') && host(set(env, 'OPENAI_BASE_URL') ?? OPENAI_API)
    if (provider === 'antigravity') {
      if (vertex(env)) return 'Google Vertex AI'

      return (
        set(env, 'GEMINI_API_KEY') && (host(set(env, 'GOOGLE_GEMINI_BASE_URL')) ?? 'Gemini API')
      )
    }
    if (provider !== 'claude-code') return
    if (set(env, 'CLAUDE_CODE_USE_BEDROCK')) return 'Amazon Bedrock'
    if (set(env, 'CLAUDE_CODE_USE_VERTEX')) return 'Google Vertex AI'
    if (set(env, 'CLAUDE_CODE_USE_FOUNDRY')) return 'Microsoft Foundry'
    if (set(env, 'ANTHROPIC_AUTH_TOKEN') || set(env, 'ANTHROPIC_API_KEY'))
      return host(set(env, 'ANTHROPIC_BASE_URL')) ?? 'Anthropic API'
    if (set(env, 'CLAUDE_CODE_OAUTH_TOKEN'))
      return host(set(env, 'ANTHROPIC_BASE_URL')) ?? 'Claude account'
  } catch {
    // A base URL that is not a URL: no provider, so the agent keeps its own sign-in.
  }
}

/** The same for Claude Code without its account token, which any key or gateway wins over. */
export const hostGatewayName = (env: NodeJS.ProcessEnv) =>
  hostProviderName('claude-code', { ...env, CLAUDE_CODE_OAUTH_TOKEN: undefined })

/** One line for the terminal: which agents use the host's provider, by variable name only. */
function summary(env: NodeJS.ProcessEnv): string | undefined {
  const lines = (['claude-code', 'codex', 'antigravity'] as const).flatMap((provider) => {
    const name = hostProviderName(provider, env)
    const names = providerVariables(provider, env).filter((key) => set(env, key))

    // A terminal gateway gives way to the host's, but not to an account token (owner-gateway.ts).
    const orGateway = hostGatewayName(env) ? '' : ' or gateway'
    const unless = provider === 'claude-code' ? `, unless it has its own key${orGateway}` : ''

    return name ? [`  ${provider}: ${name} (${names.join(', ')})${unless}`] : []
  })

  return lines.length
    ? `Model provider from this computer's environment:\n${lines.join('\n')}`
    : undefined
}

/**
 * The host's agents with its provider: its variables reach openab by name, it stands in for the
 * sign-in, and a Codex home carries its endpoint, an Antigravity home its switch to the Gemini
 * API. Unchanged without provider variables.
 */
export function withHostProvider(
  env: NodeJS.ProcessEnv,
  deps: LocalRuntimeControllerDeps,
  print: (line: string) => void = console.log,
): LocalRuntimeControllerDeps {
  const line = summary(env)

  if (!line) return deps
  print(line)
  // Claude Code with a key in the agent's own settings, or with the terminal's gateway, uses that
  // alone: none of the host's variables (key, address, model) go with it.
  const hasItsOwn = (agentHome: string) =>
    hasClaudeCredential(claudeEndpointEnv(path.join(agentHome, 'settings.json'))) ||
    deps.hasOwnerGateway?.(agentHome)
  // A provider saved in Nuphos for the agent with this home is used instead.
  const saved = (provider: LocalAgentProvider, agentHome: string | null | undefined) =>
    Boolean(
      agentHome && isAgent(provider) && readCustomProviders(path.dirname(agentHome))[provider],
    )
  // An agent signed in with a token shared through the Vault uses that token alone.
  const own = (
    provider: LocalAgentProvider,
    runtimeEnv: NodeJS.ProcessEnv,
    agentHome: string | null | undefined,
  ) =>
    runtimeEnv.NUPHOS_VAULT_SOCKET ||
    saved(provider, agentHome) ||
    (provider === 'claude-code' && agentHome && hasItsOwn(agentHome))
      ? undefined
      : hostProviderName(provider, env)

  return {
    ...deps,
    hasHostProvider: (provider) => hostProviderName(provider, env) !== undefined,
    probeCli: async (provider, runtimeEnv, agentHome) => {
      const cli = await deps.probeCli(provider, runtimeEnv, agentHome)
      const name = own(provider, runtimeEnv, agentHome)

      return name && cli.installed ? { ...cli, loggedIn: true, customProvider: name } : cli
    },
    prepareAgentHome: (provider, userDir, workspace, runtimeEnv) => {
      const home = deps.prepareAgentHome(provider, userDir, workspace, runtimeEnv)

      if (saved(provider, home)) return home
      if (provider === 'codex' && home && hostProviderName('codex', env))
        applyCodexProvider(path.join(home, 'config.toml'), {
          baseUrl: set(env, 'OPENAI_BASE_URL') ?? OPENAI_API,
          models: [],
        })
      if (provider === 'antigravity' && home && hostProviderName('antigravity', env))
        applyAntigravityProvider(home, !vertex(env))

      return home
    },
    createProcess: () => {
      const process = deps.createProcess()

      return {
        start: (options) => {
          if (!own(options.provider, options.env, options.agentHome)) return process.start(options)

          return process.start({
            ...options,
            secretEnv: { ...hostProviderEnv(options.provider, env), ...options.secretEnv },
          })
        },
        stop: () => process.stop(),
        onExit: (listener) => process.onExit(listener),
      }
    },
  }
}
