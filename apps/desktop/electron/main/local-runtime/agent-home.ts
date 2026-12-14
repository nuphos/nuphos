import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { applyAntigravityProvider } from './custom-provider-antigravity.ts'
import { applyCodexProvider } from './custom-provider-codex.ts'
import { applyOpenCodeProvider } from './custom-provider-opencode.ts'
import { claudeProviderSettings, readCustomProviders } from './custom-provider.ts'
import { linkOwnerFile } from './owner-file-link.ts'
import { LOGIN_FILE, prepareShimHome } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

const CUA_PLUGIN = 'unified-computer-use@openai-bundled'
const KEYCHAINS = path.join('Library', 'Keychains')

export const CUA_PLUGIN_CACHE = path.join(
  'plugins',
  'cache',
  'openai-bundled',
  'unified-computer-use',
)
export const CUA_CLIENT = path.join(
  'computer-use',
  'Codex Computer Use.app',
  'Contents',
  'SharedSupport',
  'SkyComputerUseClient.app',
  'Contents',
  'MacOS',
  'SkyComputerUseClient',
)

/** False when something other than a link already sits at `file`. */
function linkFrom(ownerHome: string, home: string, file: string): boolean {
  const link = path.join(home, file)
  const existing = lstatSync(link, { throwIfNoEntry: false })

  if (existing) {
    if (!existing.isSymbolicLink()) return false
    const target = path.resolve(path.dirname(link), readlinkSync(link))

    if (path.toNamespacedPath(target) === path.toNamespacedPath(path.join(ownerHome, file)))
      return true
    unlinkSync(link)
  }
  mkdirSync(path.dirname(link), { recursive: true })
  symlinkSync(path.join(ownerHome, file), link, 'junction')

  return true
}

/** The computer user's own Codex home, whose login the default Codex agent links to. */
export function codexOwnerHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME ?? path.join(env.HOME ?? os.homedir(), '.codex')
}

/**
 * A CODEX_HOME that holds only links to the user's own login and the Codex
 * App's Computer Use plugin, so Codex serving Nuphos never loads their
 * personal config.toml, MCP servers, connectors or AGENTS.md. Links rather
 * than copies: Codex refreshes the token in place, and the App updates the
 * plugin in place. The plugin supplies MCP cleanup hooks; the App's native
 * notify client separately ends the macOS Computer Use turn and its cursor.
 * Undefined when there is no login to link or the link cannot be made; Codex
 * then does not run as a local agent at all.
 */
export function prepareCodexHome(
  userDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const ownerHome = codexOwnerHome(env)
  const home = path.join(userDir, 'codex-home')
  const config = path.join(home, 'config.toml')

  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    // Without the owner's login Codex still runs, signed out, so it can be signed in from Nuphos.
    if (process.platform === 'win32') linkOwnerFile(ownerHome, home, 'auth.json')
    else linkFrom(ownerHome, home, 'auth.json')
    // Codex skips an enabled plugin that is not installed, so users without the App are unaffected.
    if (
      linkFrom(ownerHome, home, CUA_PLUGIN_CACHE) &&
      !(existsSync(config) && readFileSync(config, 'utf8').includes(CUA_PLUGIN))
    )
      appendFileSync(config, `\n[plugins."${CUA_PLUGIN}"]\nenabled = true\n`, { mode: 0o600 })

    const client = path.join(ownerHome, CUA_CLIENT)
    const contents = existsSync(config) ? readFileSync(config, 'utf8') : ''
    const lines = contents.split('\n').map((line) => line.trim())
    const tableStart = lines.findIndex((line) => line.startsWith('['))
    const root = tableStart === -1 ? lines : lines.slice(0, tableStart)
    const notifyIndex = root.findIndex((line) =>
      ['notify', '"notify"', "'notify'"].includes(line.split('=', 1)[0].trim()),
    )
    const oldNotify = `notify = ${JSON.stringify([client, 'turn-ended'])}`
    // Only the native helper needs the App's home; Codex keeps its isolated config.
    const nativeCommand = ['/usr/bin/env', `CODEX_HOME=${ownerHome}`, client, 'turn-ended']
    const notify = `notify = ${JSON.stringify(nativeCommand)}`

    // Only add the known App client, never import the owner's arbitrary notify commands.
    // Prepend: notify is a root key, not a field in the last plugin/project table.
    if (existsSync(client) && (notifyIndex === -1 || root[notifyIndex] === oldNotify))
      writeFileSync(
        config,
        notifyIndex === -1
          ? `${notify}\n${contents}`
          : contents
              .split('\n')
              .map((line, index) => (index === notifyIndex ? notify : line))
              .join('\n'),
        {
          mode: 0o600,
        },
      )
    applyCodexProvider(config, readCustomProviders(userDir).codex)

    return home
  } catch {
    return undefined
  }
}

/** The agents whose own home links the login the user's terminal already has. */
const OWNER_LOGIN_PROVIDERS: readonly LocalAgentProvider[] = [
  'grok',
  'dsh',
  'hermes',
  'pi',
  'cursor',
  'codebuddy',
  'minimax',
]

/** The login files an agent's CLI writes: its LOGIN_FILE, and MiniMax's token file beside its state. */
export function ownerLoginFiles(provider: LocalAgentProvider): string[] {
  const file = LOGIN_FILE[provider]

  if (!file) return []

  return provider === 'minimax' ? [file, path.join(path.dirname(file), 'auth.json')] : [file]
}

/**
 * Links the user's own terminal login into an agent's home, as Codex's is, so the agent starts
 * signed in while its config, MCP servers and sessions stay in the home. Only a file the user
 * has is linked: a sign-in made from Nuphos then stays in this home and never writes into theirs.
 * A link whose file is gone is dropped. A login file already here is never replaced.
 */
function linkOwnerLogin(provider: LocalAgentProvider, home: string, env: NodeJS.ProcessEnv): void {
  const ownerHome = env.HOME ?? os.homedir()

  for (const file of ownerLoginFiles(provider)) {
    try {
      const link = path.join(home, file)

      if (statSync(path.join(ownerHome, file), { throwIfNoEntry: false })?.isFile()) {
        mkdirSync(path.dirname(link), { recursive: true, mode: 0o700 })
        if (process.platform === 'win32') linkOwnerFile(ownerHome, home, file)
        else linkFrom(ownerHome, home, file)
      } else if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(link)
    } catch {
      // The agent still runs, signed out or with its own login.
    }
  }
}

function ancestorsOf(dir: string): string[] {
  const ancestors: string[] = []

  for (let parent = path.dirname(dir); ; parent = path.dirname(parent)) {
    ancestors.push(parent)
    if (path.dirname(parent) === parent) return ancestors
  }
}

/**
 * The user settings Claude Code reads from its isolated CLAUDE_CONFIG_DIR. The
 * workspace sits under the owner's home, so Claude Code's walk up from it would
 * otherwise still find ~/.claude/CLAUDE.md and ~/CLAUDE.md.
 */
export function claudeHomeSettings(workspace: string): Record<string, unknown> {
  return {
    syncClaudeAiSkills: false,
    syncClaudeAiPlugins: false,
    claudeMdExcludes: ancestorsOf(path.resolve(workspace)).flatMap((dir) =>
      ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', '.claude/rules/**'].map((file) =>
        path.join(dir, file).replaceAll('\\', '/'),
      ),
    ),
  }
}

/** The API key this agent was signed in with (claude-login.mjs), which a rewrite keeps. */
function apiKeyEnv(file: string): { env?: { ANTHROPIC_API_KEY: string } } {
  try {
    const key = (
      JSON.parse(readFileSync(file, 'utf8')) as { env?: { ANTHROPIC_API_KEY?: unknown } }
    ).env?.ANTHROPIC_API_KEY

    return typeof key === 'string' && key ? { env: { ANTHROPIC_API_KEY: key } } : {}
  } catch {
    return {}
  }
}

/**
 * A CLAUDE_CONFIG_DIR of Nuphos's own, so Claude Code serving Nuphos never
 * loads the owner's settings, hooks, plugins, skills, MCP servers or
 * CLAUDE.md. On macOS the login uses the terminal Keychain independently of
 * this directory; other platforms keep their existing file-backed login.
 */
export function prepareClaudeHome(userDir: string, workspace: string): string | undefined {
  const home = path.join(userDir, 'claude-home')

  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const file = path.join(home, 'settings.json')
    const own = claudeProviderSettings(userDir) ?? apiKeyEnv(file)

    writeFileSync(
      file,
      `${JSON.stringify({ ...claudeHomeSettings(workspace), ...own }, null, 2)}\n`,
      { mode: 0o600 },
    )

    return home
  } catch {
    return undefined
  }
}

/** A plain home, which for OpenCode and Antigravity also carries the provider saved beside it. */
function prepareOwnHome(provider: LocalAgentProvider, userDir: string): string | undefined {
  const home = prepareShimHome(provider, userDir)

  try {
    if (home && provider === 'opencode') applyOpenCodeProvider(userDir, home)
    if (home && provider === 'antigravity') {
      const saved = readCustomProviders(userDir).antigravity

      // Google Cloud runs on its variables alone; the Gemini API needs the switch.
      applyAntigravityProvider(home, saved !== undefined && saved.type !== 'google-cloud')
    }

    return home
  } catch {
    return undefined
  }
}

export function prepareAgentHome(
  provider: LocalAgentProvider,
  userDir: string,
  workspace: string,
  env: NodeJS.ProcessEnv = process.env,
  /** False on a Box, whose agents sign in apart from the machine's own users. */
  shareLogin = true,
): string | undefined {
  if (provider === 'codex') return prepareCodexHome(userDir, env)
  if (provider === 'claude-code') return prepareClaudeHome(userDir, workspace)
  const home = prepareOwnHome(provider, userDir)

  if (home && provider === 'opencode') dropEmptyOpenRouterGift(home)
  if (home && provider === 'antigravity') linkKeychains(home, env)
  if (home && shareLogin && OWNER_LOGIN_PROVIDERS.includes(provider))
    linkOwnerLogin(provider, home, env)

  return home
}

/**
 * A free Box's OpenCode signed out before #5341 kept the gifted OpenRouter model (box-openrouter.ts
 * in the backend) beside an OpenRouter entry holding nothing, so every prompt asked for a key.
 * Without that entry OpenCode falls back to its free model. Any other config stays as it is.
 */
function dropEmptyOpenRouterGift(home: string): void {
  const file = path.join(home, '.config', 'opencode', 'opencode.json')

  try {
    const config = JSON.parse(readFileSync(file, 'utf8'))

    if (config.model !== 'openrouter/deepseek/deepseek-v4.1-flash') return
    if (JSON.stringify(config.provider?.openrouter) !== '{"options":{}}') return
    delete config.provider.openrouter
    writeFileSync(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  } catch {
    // Missing or not plain JSON: not the gift's config.
  }
}

/**
 * The computer's own Antigravity signs in with the OS keyring, as its terminal `agy` does
 * (FILE_LOGIN_ENV). macOS finds the login Keychain through HOME, so this home links the account's,
 * as a session home does (session-home.mjs). An account without one (Linux, Windows) needs none.
 * Without the link `agy` keeps its token in a file in this home instead.
 */
function linkKeychains(home: string, env: NodeJS.ProcessEnv): void {
  const ownerHome = env.HOME ?? os.homedir()

  try {
    if (existsSync(path.join(ownerHome, KEYCHAINS))) linkFrom(ownerHome, home, KEYCHAINS)
  } catch {
    // The agent still runs, signed in with its own file.
  }
}

/** Added instances do not import file-based logins. */
export function prepareIsolatedAgentHome(
  provider: LocalAgentProvider,
  userDir: string,
  workspace: string,
): string | undefined {
  if (provider === 'claude-code') return prepareClaudeHome(userDir, workspace)
  if (provider !== 'codex') return prepareOwnHome(provider, userDir)
  const home = path.join(userDir, 'codex-home')

  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    // A keychain store would be shared across instances; keep each login in its own home.
    const config = path.join(home, 'config.toml')

    if (!existsSync(config))
      writeFileSync(config, 'cli_auth_credentials_store = "file"\n', { mode: 0o600 })
    applyCodexProvider(config, readCustomProviders(userDir).codex)

    return home
  } catch {
    return undefined
  }
}
