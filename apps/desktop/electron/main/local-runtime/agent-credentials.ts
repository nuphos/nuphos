import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { DSH_PROFILE_PATCH, dshProfileMethod } from '../../../../runtime/image/dsh-auth.mjs'

import { locateAgentCli, run } from './agent-cli.ts'
import {
  OPENCODE_AUTH_LIST,
  openCodeConnected,
  openCodeCredentials,
  openCodeLogout,
} from './agent-cli-opencode.ts'
import { agentCliEnv } from './config.ts'
import { dropOwnerCodexProvider } from './owner-codex-provider.ts'
import { OWNER_LOGIN_OFF, OWNER_LOGIN_PROVIDERS } from './owner-login.ts'
import { MINIMAX_LOGIN_FILES } from '../../../../runtime/image/minimax-auth.mjs'
import { LOGIN_FILE } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'
import type { LocalRuntimeControllerDeps } from './controller-types.ts'

/** The files besides its LOGIN_FILE in which an agent's home keeps a sign-in. */
const CREDENTIAL_FILES: Partial<Record<LocalAgentProvider, readonly string[]>> = {
  'claude-code': ['.credentials.json', '.nuphos-oauth-token.json'],
  codex: ['auth.json', '.nuphos-auth-revision'],
  // The CLI's token file, where an added agent or a Box keeps it (FILE_LOGIN_ENV). The computer's
  // own Antigravity on a person's computer signs in with the OS keyring, which is never deleted.
  // A Gemini API key or Google Cloud project signed in through Nuphos is saved beside it.
  antigravity: [
    '.gemini/antigravity-cli/antigravity-oauth-token',
    '.nuphos/antigravity-provider.json',
    '.nuphos/antigravity-adc.json',
  ],
  // OpenCode 1.x; 2.x keeps its credentials in a database, which logoutOpenCode empties.
  opencode: ['.local/share/opencode/auth.json'],
  // MiniMax has no LOGIN_FILE: each region's state and token, and the chosen region.
  minimax: MINIMAX_LOGIN_FILES,
  // Oh My Pi's database of logins, with the settings, usage and cache it also keeps there. It runs in
  // WAL mode, so a login can still be in the -wal file, and a leftover one would replay into a new store.
  omp: ['.omp/agent/agent.db', '.omp/agent/agent.db-wal', '.omp/agent/agent.db-shm'],
}

/** What opencode-login.mjs saves in OpenCode's config for Bedrock; its region stays. */
const BEDROCK_SECRETS = ['accessKeyId', 'secretAccessKey', 'sessionToken', 'apiKey']

/** The homes in `dir`: its directories only, as markers such as `.sweep` sit beside them. */
const homesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name))
  } catch (error) {
    // Only a home with no conversations yet: any other error would leave their logins.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Whether a folder between `home` and `file` is a link. What it leads to is not this home's to
 * change: the terminal's own logins, say.
 */
function inLinkedFolder(home: string, file: string): boolean {
  for (let folder = path.dirname(file); folder !== '.'; folder = path.dirname(folder))
    if (lstatSync(path.join(home, folder), { throwIfNoEntry: false })?.isSymbolicLink()) return true

  return false
}

/** Each conversation's home mirrors the agent's, and Pi copies its login into it. */
function conversationHomes(home: string): string[] {
  const sessions = path.join('.nuphos', 'session-homes')

  return inLinkedFolder(home, path.join(sessions, '*')) ? [] : homesIn(path.join(home, sessions))
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const objectAt = (json: unknown, at: readonly string[]): Record<string, unknown> | undefined => {
  const found = at.reduce((value, key) => (isRecord(value) ? value[key] : undefined), json)

  return isRecord(found) ? found : undefined
}

/** What a JSON file holds; undefined when it is missing or not plain JSON. */
function readJson(file: string): unknown {
  let json: unknown

  try {
    json = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // Missing or not JSON.
  }

  return json
}

/**
 * Drops `keys` from the object at `at` in a JSON file and keeps the rest of it. A file that
 * is missing or not plain JSON stays as it is: opencode-login.mjs and claude-login.mjs only
 * ever save a credential in plain JSON.
 */
function dropJsonKeys(file: string, at: readonly string[], keys: readonly string[]): void {
  const json = readJson(file)
  const parent = objectAt(json, at)

  if (!parent || !keys.some((key) => key in parent)) return
  for (const key of keys) Reflect.deleteProperty(parent, key)
  const next = `${file}.${String(process.pid)}.tmp`

  writeFileSync(next, `${JSON.stringify(json, null, 2)}\n`, { mode: 0o600 })
  renameSync(next, file)
}

/** What OpenCode's sign-in left outside its credential files: in its config and the gateway's home. */
function dropOpenCodeSecrets(home: string): void {
  const config = path.join('.config', 'opencode', 'opencode.json')
  // OpenCode data in the gateway's home beside this one: no agent reads it.
  const gatewayData = path.join('openab-home-opencode', '.local', 'share', 'opencode')

  if (!inLinkedFolder(path.dirname(home), gatewayData))
    rmSync(path.join(path.dirname(home), gatewayData), { recursive: true, force: true })
  if (inLinkedFolder(home, config)) return
  const file = path.join(home, config)

  dropJsonKeys(file, ['provider', 'amazon-bedrock', 'options'], BEDROCK_SECRETS)
  // The OpenRouter key a new account's free Box comes with (box-openrouter.ts in the backend),
  // with its entry: OpenCode keeps a configured provider's model even with no key for it.
  dropJsonKeys(file, ['provider'], ['openrouter'])
}

/**
 * What a home took from the terminal's provider settings: Codex's model provider, and the custom
 * provider routeOwnerDsh copied into DSH's profile.
 */
function dropOwnerProvider(provider: LocalAgentProvider, home: string): void {
  if (provider === 'codex') dropOwnerCodexProvider(home)
  if (provider !== 'dsh') return
  const file = path.join(home, '.dsh', DSH_PROFILE_PATCH)

  if (existsSync(file) && dshProfileMethod(readFileSync(file, 'utf8')) === 'custom')
    rmSync(file, { force: true })
}

/**
 * Deletes every credential an agent's home holds, so it runs signed out; its settings,
 * sessions and workspace stay. Missing files are fine. Claude's Keychain entry is not a
 * file here: the caller deletes it.
 */
export function deleteAgentCredentials(provider: LocalAgentProvider, home: string): void {
  const files = [...(CREDENTIAL_FILES[provider] ?? []), LOGIN_FILE[provider] ?? []].flat()
  const homes = [home, ...conversationHomes(home)]

  for (const at of homes)
    for (const file of files)
      if (!inLinkedFolder(at, file)) rmSync(path.join(at, file), { force: true })
  // The terminal's own login stays; this home just stops linking it (or, for Pi, copying its
  // API keys, and for Claude Code and Codex, taking its gateway or model provider), or the next
  // start would.
  if (
    (OWNER_LOGIN_PROVIDERS.includes(provider) ||
      provider === 'pi' ||
      provider === 'claude-code' ||
      provider === 'codex') &&
    existsSync(home)
  )
    writeFileSync(path.join(home, OWNER_LOGIN_OFF), '')
  for (const at of homes) dropOwnerProvider(provider, at)
  if (provider === 'claude-code')
    dropJsonKeys(path.join(home, 'settings.json'), ['env'], ['ANTHROPIC_API_KEY'])
  if (provider === 'opencode') dropOpenCodeSecrets(home)
}

const OPENCODE_SIGNED_IN =
  'OpenCode still holds provider credentials Nuphos cannot remove. Sign them out in OpenCode, then try again'
const STILL_SIGNED_IN =
  'The agent is still signed in, for example with an API key set on this computer. Remove it there, then try again'
const OPENCODE_LINKED =
  'OpenCode’s data folder in this agent’s home is a link and still holds a login, so Nuphos did not sign it out. Run `opencode auth logout` for it, then try again'
const OPENCODE_LINKED_CONFIG =
  'OpenCode’s config folder in this agent’s home is a link, so Nuphos did not change it. Remove the Amazon Bedrock keys and the openrouter entry from its opencode.json, then try again'
const OPENCODE_UNREAD =
  'Nuphos could not read which providers OpenCode is signed in to, so it did not sign it out. Try again'

const OPENCODE_AUTH = path.join('.local', 'share', 'opencode', 'auth.json')

/** The error for a login that deleteAgentCredentials left behind a linked folder, or ''. */
function openCodeKeptLogin(home: string): string {
  const config = path.join('.config', 'opencode', 'opencode.json')

  if (inLinkedFolder(home, config)) {
    const providers = objectAt(readJson(path.join(home, config)), ['provider'])
    const bedrock = objectAt(providers, ['amazon-bedrock', 'options'])

    if (providers?.openrouter || BEDROCK_SECRETS.some((key) => bedrock?.[key]))
      return OPENCODE_LINKED_CONFIG
  }
  const logins = objectAt(readJson(path.join(home, OPENCODE_AUTH)), [])

  return inLinkedFolder(home, OPENCODE_AUTH) && Object.keys(logins ?? {}).length > 0
    ? OPENCODE_LINKED
    : ''
}

/**
 * Logs OpenCode 2.x out of every provider credential its database holds in this home, one at a
 * time; its sessions stay. A logout that fails is left to the list read after it: OpenCode exits
 * 1 for a credential that is already gone. Whether a provider is still connected: false also
 * without OpenCode, undefined when the list cannot be read (a 1.x CLI has none). With
 * `listOnly` it logs nothing out.
 */
export async function logoutOpenCode(
  env: NodeJS.ProcessEnv,
  agentHome: string,
  listOnly = false,
): Promise<boolean | undefined> {
  const file = await locateAgentCli('opencode', env)

  if (!file) return false
  const runtimeEnv = agentCliEnv({ provider: 'opencode', env, agentHome, cliPath: file })
  const list = () => run(file, OPENCODE_AUTH_LIST, runtimeEnv).catch(() => '')

  const found = listOnly ? [] : openCodeCredentials(await list())

  for (const { integration, credential } of found)
    await run(file, openCodeLogout(integration, credential), runtimeEnv).catch(() => '')

  return openCodeConnected(await list())
}

/**
 * Whether the agent is still signed in once its credentials were deleted, so a reset fails
 * rather than reports a sign-out it could not make: a key in the computer's environment, say.
 * OpenCode is always signed in, to its free models, so its CLI status cannot tell: logs each
 * credential out, then asks OpenCode whether any provider is still connected. Only a list it
 * read and found empty will do; a 1.x CLI has no list, its login being the file deleted before
 * this. The error to fail with, or undefined.
 */
export async function credentialsLeft(
  provider: LocalAgentProvider,
  home: string,
  deps: Pick<LocalRuntimeControllerDeps, 'probeCli' | 'userEnv'> & {
    logout?: typeof logoutOpenCode
  },
): Promise<Error | undefined> {
  const env = await deps.userEnv()

  if (provider !== 'opencode') {
    const cli = await deps.probeCli(provider, env, home).catch(() => undefined)

    return cli?.installed && cli.loggedIn ? new Error(STILL_SIGNED_IN) : undefined
  }
  const kept = openCodeKeptLogin(home)

  if (kept) return new Error(kept)
  // OpenCode's logout would follow a linked data folder, so only its list is read there.
  const linked = inLinkedFolder(home, OPENCODE_AUTH)
  const logout = deps.logout ?? logoutOpenCode
  const connected = await logout(env, home, linked).catch(() => undefined)

  const stillIn = linked ? OPENCODE_LINKED : OPENCODE_SIGNED_IN

  if (connected !== undefined) return connected ? new Error(stillIn) : undefined
  const cli = await deps.probeCli(provider, env, home).catch(() => {})

  if (!cli) return new Error(OPENCODE_UNREAD)
  if (!cli.installed) return undefined
  const major = Number(cli.version?.split('.')[0])

  return Number.isNaN(major) || major >= 2 ? new Error(OPENCODE_UNREAD) : undefined
}
