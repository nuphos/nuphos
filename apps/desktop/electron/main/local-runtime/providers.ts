import { mkdirSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { copilotSignedIn } from '../../../../runtime/image/copilot-auth.mjs'
import { DSH_PROFILE_PATCH, dshSignedIn } from '../../../../runtime/image/dsh-auth.mjs'
import { modelBlock } from '../../../../runtime/image/hermes-session.mjs'
import { minimaxRegion } from '../../../../runtime/image/minimax-auth.mjs'

import type { LocalAgentProvider } from '../../../src/api/local-agent-providers.ts'

export {
  LOCAL_AGENT_PROVIDERS,
  WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS,
} from '../../../src/api/local-agent-providers.ts'
export type { LocalAgentProvider } from '../../../src/api/local-agent-providers.ts'

export const LOCAL_AGENT_NAMES: Record<LocalAgentProvider, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  grok: 'Grok Build',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  dsh: 'DeepSeek Harness',
  hermes: 'Hermes Agent',
  pi: 'Pi',
  cursor: 'Cursor',
  codebuddy: 'CodeBuddy',
  minimax: 'MiniMax Code',
  copilot: 'GitHub Copilot',
  omp: 'Oh My Pi',
  custom: 'Custom ACP',
}

/**
 * Grok Build, Antigravity, OpenCode, DeepSeek Harness, Hermes Agent, Pi, Cursor, CodeBuddy, MiniMax Code, GitHub Copilot and Oh My Pi run behind the image's
 * ACP shim, whose /home/node this home stands in for. openab runs their login wrapper under its own
 * HOME, so the shim and the wrapper are both told the CLI and the home.
 */
/**
 * Antigravity keeps its token in the OS keyring under a key with no home in it, so every home of
 * one OS user shares that sign-in: the computer's own Antigravity uses it as the terminal's `agy`
 * does. This makes the token a file in the agent's own home instead, for an added agent, which
 * signs in to an account of its own, and on a Box, whose reset deletes that file.
 */
export const FILE_LOGIN_ENV = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }

export function shimEnv(cliPath: string, home: string): Record<string, string> {
  return {
    HOME: home,
    USERPROFILE: home,
    NUPHOS_AGENT_EXECUTABLE: cliPath,
    NUPHOS_AGENT_HOME: home,
  }
}

/**
 * The HOME a native ACP agent runs with for Nuphos, as /home/node is in the
 * cloud runtime: it starts empty, so the owner's own login and config stay out,
 * and the agent's Sign in writes its credential here.
 */
export function prepareShimHome(provider: LocalAgentProvider, userDir: string): string | undefined {
  const home = path.join(userDir, `${provider}-home`)

  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })

    return home
  } catch {
    return undefined
  }
}

/** The home an agent runs with for Nuphos, under the user's own directory. */
export const agentHomeName = (provider: LocalAgentProvider) =>
  provider === 'claude-code' ? 'claude-home' : `${provider}-home`

/** Grok Build, DeepSeek Harness, Hermes Agent, Pi, Cursor, CodeBuddy, MiniMax Code and GitHub Copilot are asked for no status:
 *  their login is this file, as in the cloud runtime. */
export const LOGIN_FILE: Partial<Record<LocalAgentProvider, string>> = {
  grok: '.grok/auth.json',
  dsh: '.dsh/.credentials.yaml',
  hermes: '.hermes/auth.json',
  pi: '.pi/agent/auth.json',
  // Its file store (cursor-login.mjs): ~/.cursor on macOS, XDG's config directory elsewhere.
  cursor: process.platform === 'darwin' ? '.cursor/auth.json' : '.config/cursor/auth.json',
  // codebuddy-login.mjs: its data directory under the OS home.
  codebuddy: `${process.platform === 'darwin' ? 'Library/Application Support' : '.local/share'}/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`,
  // copilot-login.mjs: the accounts signed in, and with its file store the token beside them.
  copilot: '.copilot/config.json',
}

/** Whether a Hermes config names a provider for its model; `auto` names none. It reads block-style
 *  YAML, which Hermes and Desktop write: the phone and the backend build this without a parser. */
export function namesHermesProvider(config: string): boolean {
  const block = modelBlock(config)
  const indent = /^([ \t]+)[^ \t#\r\n]/mu.exec(block)?.[1]
  const line = indent ? new RegExp(`^${indent}provider:(.*)$`, 'mu').exec(block)?.[1] : ''
  const value = (line ?? '').replace(/#.*|["']/gu, '').trim()

  return !['', 'auto', 'null', '~'].includes(value)
}

/** Hermes keeps the chosen provider in its config, not with the login: without one, only an
 *  OpenRouter key is found on its own, and every other turn fails with no model provider set. */
async function hermesSignedIn(agentHome: string): Promise<boolean> {
  const read = (file: string) =>
    readFile(path.join(agentHome, '.hermes', file), 'utf8').catch(() => '')
  const auth = await read('auth.json')

  if (auth.length <= 2) return false
  if (namesHermesProvider(await read('config.yaml'))) return true
  try {
    const { credential_pool: pool } = JSON.parse(auth) as {
      credential_pool?: { openrouter?: unknown[] }
    }

    return Boolean(pool?.openrouter?.length)
  } catch {
    return false
  }
}

/** Whether the agent's home holds its login; undefined for an agent its CLI reports on. */
export async function homeLogin(
  provider: LocalAgentProvider,
  agentHome: string,
): Promise<boolean | undefined> {
  // mcode has a login per region, and writes its state file while it waits for approval too.
  if (provider === 'minimax') return minimaxRegion(agentHome) !== undefined
  const file = LOGIN_FILE[provider]

  if (!file) return undefined
  const full = path.join(agentHome, file)

  if (provider === 'hermes') return hermesSignedIn(agentHome)

  // Copilot's config.json also holds trusted folders and plugins: only an account is a login.
  if (provider === 'copilot') return copilotSignedIn(await readFile(full, 'utf8').catch(() => ''))
  // DSH's login only counts for the route its profile takes, which may be another one's.
  if (provider === 'dsh')
    return dshSignedIn(
      await readFile(full, 'utf8').catch(() => ''),
      await readFile(path.join(agentHome, '.dsh', DSH_PROFILE_PATCH), 'utf8').catch(() => null),
    )
  const found = await stat(full).catch(() => null)

  return Boolean(found?.isFile() && found.size > 2)
}

/** An agent never serves Nuphos from the owner's own home, where their personal config lives. */
export const AGENT_HOME_UNAVAILABLE: Record<LocalAgentProvider, string> = {
  'claude-code': 'Nuphos could not prepare a separate Claude Code home on this computer.',
  codex: 'Sign in to Codex on this computer with `codex login`, then check again.',
  grok: 'Nuphos could not prepare a separate Grok Build home on this computer.',
  antigravity: 'Nuphos could not prepare a separate Antigravity home on this computer.',
  opencode: 'Nuphos could not prepare a separate OpenCode home on this computer.',
  dsh: 'Nuphos could not prepare a separate DeepSeek Harness home on this computer.',
  hermes: 'Nuphos could not prepare a separate Hermes Agent home on this computer.',
  pi: 'Nuphos could not prepare a separate Pi home on this computer.',
  cursor: 'Nuphos could not prepare a separate Cursor home on this computer.',
  codebuddy: 'Nuphos could not prepare a separate CodeBuddy home on this computer.',
  minimax: 'Nuphos could not prepare a separate MiniMax Code home on this computer.',
  copilot: 'Nuphos could not prepare a separate GitHub Copilot home on this computer.',
  omp: 'Nuphos could not prepare a separate Oh My Pi home on this computer.',
  custom: 'Nuphos could not prepare a separate home for the custom agent on this computer.',
}

export const INSTALL_HINT: Record<LocalAgentProvider, string> = {
  'claude-code': 'Install Claude Code on this computer to run it as a local runtime.',
  codex: 'Install Codex on this computer to run it as a local runtime.',
  grok: 'Install Grok Build on this computer to run it as a local runtime.',
  antigravity:
    'Install Antigravity CLI 1.5.26 or newer on this computer to run it as a local runtime.',
  opencode: 'Install OpenCode on this computer to run it as a local runtime.',
  dsh: 'Install DeepSeek Harness with `npm install -g @deepseek-ai/dsh@latest` (Node.js 24.9 or newer) to run it as a local runtime.',
  hermes:
    'Install Hermes Agent with its one-line installer from hermes-agent.nousresearch.com, which sets up Python and uv itself, to run it as a local runtime.',
  pi: 'Install Pi with `npm install -g @earendil-works/pi-coding-agent` (Node.js 22.19 or newer) to run it as a local runtime.',
  cursor:
    'Install the Cursor CLI with `curl https://cursor.com/install -fsS | bash` to run it as a local runtime.',
  codebuddy:
    'Install CodeBuddy Code with `npm install -g @tencent-ai/codebuddy-code` to run it as a local runtime.',
  minimax:
    'Install MiniMax Code with `npm install -g @minimax-ai/code` (Node.js 22.19 to 22.x, or 24 and newer) to run it as a local runtime.',
  copilot:
    'Install GitHub Copilot CLI with `npm install -g @github/copilot` to run it as a local runtime. It needs a GitHub Copilot plan.',
  omp: 'Install Oh My Pi with `curl -fsSL https://omp.sh/install | bash` (on Windows, `irm https://omp.sh/install.ps1 | iex`) to run it as a local runtime.',
  custom: "Choose Custom ACP in the + menu on this computer's tile to set its command.",
}
