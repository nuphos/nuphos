import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { modelBlock } from '../../../../runtime/image/hermes-session.mjs'
import { MINIMAX_LOGIN_FILES } from '../../../../runtime/image/minimax-auth.mjs'

import { LOGIN_FILE, namesHermesProvider } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

/** Left in a home signed out from Nuphos, so the terminal's login is not linked back. */
export const OWNER_LOGIN_OFF = '.nuphos-no-terminal-login'

/** The agents whose own home links the login the user's terminal already has. */
export const OWNER_LOGIN_PROVIDERS: readonly LocalAgentProvider[] = [
  'grok',
  'dsh',
  'hermes',
  'cursor',
  'codebuddy',
  'minimax',
]

/**
 * The agents that can run on the sign-in the computer's own CLI has: those linked here, and the two
 * whose homes link theirs on their own. Any other may say it is signed in without one, as OpenCode does.
 */
export const OWN_SIGN_IN_PROVIDERS: readonly LocalAgentProvider[] = [
  'claude-code',
  'codex',
  ...OWNER_LOGIN_PROVIDERS,
]

/** The login files an agent's CLI writes: its LOGIN_FILE, or MiniMax's for both regions. */
export function ownerLoginFiles(provider: LocalAgentProvider): readonly string[] {
  if (provider === 'minimax') return MINIMAX_LOGIN_FILES
  const file = LOGIN_FILE[provider]

  return file ? [file] : []
}

/**
 * Links the user's own terminal login into an agent's home, as Codex's is, so the agent starts
 * signed in while its config, MCP servers and sessions stay in the home. Only a file the user
 * has is linked, and never copied: a sign-in or token refresh made from Nuphos then stays in
 * this home (or is the terminal's own write through the link) and never overwrites theirs.
 * A link whose file is gone is dropped. A login file already here is never replaced, and a home
 * signed out from Nuphos stays unlinked. Where Windows allows no file link, the agent runs
 * signed out.
 */
export function linkOwnerLogin(
  provider: LocalAgentProvider,
  home: string,
  env: NodeJS.ProcessEnv,
): void {
  const ownerHome = env.HOME ?? os.homedir()

  if (lstatSync(path.join(home, OWNER_LOGIN_OFF), { throwIfNoEntry: false })) return
  if (provider === 'hermes') importOwnerHermesModel(home, env)
  for (const file of ownerLoginFiles(provider)) {
    try {
      const link = path.join(home, file)
      const own = statSync(path.join(ownerHome, file), { throwIfNoEntry: false })?.isFile()
      const existing = lstatSync(link, { throwIfNoEntry: false })

      const target = path.join(ownerHome, file)

      if (existing?.isSymbolicLink()) {
        if (own && readlinkSync(link) === target) continue
        unlinkSync(link)
      } else if (existing) continue
      if (!own) continue
      mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 })
      symlinkSync(target, link, 'file')
    } catch {
      // The agent still runs, signed out or with its own login.
    }
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const readJson = (file: string): Record<string, unknown> => {
  try {
    return asRecord(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return {}
  }
}

/** The JSON object a file holds, {} when it is missing, undefined when it is anything else. */
function ownJson(file: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'))

    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? {} : undefined
  }
}

/**
 * Starts the computer's own Pi with what the user set up in their terminal's Pi: its custom
 * providers (models.json), its default model, and its API keys. Pi's OAuth logins stay out:
 * each conversation copies this home's auth.json, which would spend their refresh token. An entry
 * this home already has is kept and the rest is added, so nothing set up in Nuphos is replaced, and a
 * home signed out from Nuphos takes nothing back. This runs on every start, so an entry removed from
 * this home comes back from the terminal until the home is signed out from Nuphos.
 */
export function importOwnerPi(home: string, env: NodeJS.ProcessEnv): void {
  const from = env.PI_CODING_AGENT_DIR ?? path.join(env.HOME ?? os.homedir(), '.pi', 'agent')
  const to = path.join(home, '.pi', 'agent')

  if (path.resolve(from) === path.resolve(to)) return
  if (lstatSync(path.join(home, OWNER_LOGIN_OFF), { throwIfNoEntry: false })) return
  const settings = readJson(path.join(from, 'settings.json'))
  const files: Record<string, Record<string, unknown>> = {
    'models.json': readJson(path.join(from, 'models.json')),
    'settings.json': Object.fromEntries(
      ['defaultProvider', 'defaultModel']
        .filter((key) => typeof settings[key] === 'string')
        .map((key) => [key, settings[key]]),
    ),
    'auth.json': Object.fromEntries(
      Object.entries(readJson(path.join(from, 'auth.json'))).filter(
        ([, entry]) => (entry as { type?: unknown } | null)?.type === 'api_key',
      ),
    ),
  }

  for (const [name, value] of Object.entries(files)) {
    if (!Object.keys(value).length) continue
    const file = path.join(to, name)
    const own = ownJson(file)

    // A file in this home that is not a plain JSON object is left as it is.
    if (!own) continue
    // The default provider and model are one choice: take the terminal's pair only when this
    // home has neither, or it could end up on one provider with the other's model.
    const taken =
      name === 'settings.json' && ('defaultProvider' in own || 'defaultModel' in own) ? {} : value
    // Every file is a map of providers or settings: an entry this home has stays, the rest is added.
    const merged =
      name === 'models.json'
        ? {
            ...taken,
            ...own,
            providers: { ...asRecord(taken.providers), ...asRecord(own.providers) },
          }
        : { ...taken, ...own }

    try {
      mkdirSync(to, { recursive: true, mode: 0o700 })
      writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 })
    } catch {
      // Not writable: Pi still runs, asking for a sign-in.
    }
  }
}

/**
 * Gives the computer's own Hermes the model and provider chosen in the user's terminal: the linked
 * login does not carry them, and Hermes runs no turn without them. A home that names a provider
 * keeps its own.
 */
function importOwnerHermesModel(home: string, env: NodeJS.ProcessEnv): void {
  const read = (dir: string) => {
    try {
      return readFileSync(path.join(dir, '.hermes', 'config.yaml'), 'utf8').replace(/\r\n/g, '\n')
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? '' : undefined
    }
  }
  const own = read(home)
  const model = modelBlock(read(env.HOME ?? os.homedir()) ?? '')

  if (own === undefined || namesHermesProvider(own) || !namesHermesProvider(model)) return
  try {
    mkdirSync(path.join(home, '.hermes'), { recursive: true, mode: 0o700 })
    const rest = own.replace(modelBlock(own), () => '').replace(/^\n+/, '')

    writeFileSync(path.join(home, '.hermes', 'config.yaml'), `${model}\n${rest}`, { mode: 0o600 })
  } catch {
    // Not writable: Hermes reads as signed out.
  }
}

/** What Claude Code's settings `env` sets to send its requests to a gateway, and the model it asks for. */
const CLAUDE_ENDPOINT_ENV = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
] as const

/** The gateway variables a Claude Code settings file sets; only strings, the rest is not ours. */
export function claudeEndpointEnv(file: string): Record<string, string> {
  const env = (readJson(file).env ?? {}) as Record<string, unknown>

  return Object.fromEntries(
    CLAUDE_ENDPOINT_ENV.flatMap((key) =>
      typeof env[key] === 'string' && env[key] ? [[key, env[key]]] : [],
    ),
  )
}

export const hasClaudeCredential = (env: Record<string, string>): boolean =>
  Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)

/**
 * The gateway the user's terminal Claude Code already uses, for the computer's own Claude Code
 * to start with: its settings.json `env`, but only with a key or token in it (an address alone
 * would send the account login to the gateway). A home signed out from
 * Nuphos takes nothing. The terminal's account login is never read.
 */
export function ownerClaudeEnv(home: string, ownerDir: string): Record<string, string> {
  if (lstatSync(path.join(home, OWNER_LOGIN_OFF), { throwIfNoEntry: false })) return {}
  const owner = claudeEndpointEnv(path.join(ownerDir, 'settings.json'))

  return hasClaudeCredential(owner) ? owner : {}
}
