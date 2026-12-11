// The computer's own agents this host lists: one per provider, named by its provider, kept in
// agents.json until someone removes it. Added agents (instances.json) are named by an instance id.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'

import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { credentialsLeft, deleteAgentCredentials } from './agent-credentials.ts'
import { codexOwnerHome } from './agent-home.ts'
import { prepareHomeFor, userDir } from './controller-types.ts'
import { isAgent, providerAccount } from './custom-provider.ts'
import { agentHomeName } from './providers.ts'
import { writeVaultRef } from './vault-token.ts'

import type { LocalAgentProvider } from './agent-cli.ts'
import type { LocalRuntimeControllerDeps, LocalRuntimeState } from './controller-types.ts'

const FILE = 'agents.json'

export type OwnAgentMethod = 'remove' | 'reset' | 'commit' | 'adopt'
/** The controller that runs the agents. */
export type OwnAgentHost = {
  /** Checks agents again, which starts a listed one that is not running. */
  refresh: (
    restart: boolean,
    providers: LocalAgentProvider[],
    signedIn?: boolean,
  ) => Promise<unknown>
  /** Runs `work` with an agent stopped; the next refresh starts it again if it is listed. */
  whileStopped: <T>(
    provider: LocalAgentProvider,
    work: () => Promise<T> | T,
  ) => Promise<T | undefined>
  state: () => Pick<LocalRuntimeState, 'agents'>
}

/** The listed providers; undefined before the first start that keeps a list. */
export function readOwnAgents(dir: string): LocalAgentProvider[] | undefined {
  try {
    const { agents } = JSON.parse(readFileSync(path.join(dir, FILE), 'utf8')) as {
      agents?: unknown
    }

    if (!Array.isArray(agents)) throw new Error('Invalid runtime inventory')

    return LOCAL_AGENT_PROVIDERS.filter((provider) => agents.includes(provider))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export function writeOwnAgents(dir: string, agents: Iterable<LocalAgentProvider>): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, FILE)

  writeFileSync(`${file}.tmp`, JSON.stringify({ agents: [...agents] }), { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

/** openab keeps a session map from an agent's first session on: the agent was used. */
export const usedAgent = (dir: string, provider: LocalAgentProvider) =>
  existsSync(path.join(dir, `openab-home-${provider}`, '.openab', 'thread_map.json'))

/** OpenCode runs signed out on its free models, so on a person's computer only a config Nuphos
 *  wrote, a custom provider's, says someone set it up. A Box's was installed for it. */
const configuredOpenCode = (dir: string) =>
  existsSync(path.join(dir, agentHomeName('opencode'), '.config', 'opencode', 'opencode.json'))

/**
 * A Box's whole computer is Nuphos's, so its Codex login, which the agent's home links to, is
 * Nuphos's to delete. On a person's computer it is their own CLI login: never touched.
 */
function deleteOwnerLogin(
  deps: LocalRuntimeControllerDeps,
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
) {
  if (deps.ownsMachine && provider === 'codex')
    rmSync(path.join(codexOwnerHome(env), 'auth.json'), { force: true })
}

function ownProvider(provider: unknown): LocalAgentProvider {
  if (!LOCAL_AGENT_PROVIDERS.includes(provider as LocalAgentProvider))
    throw new Error('Invalid runtime provider')

  return provider as LocalAgentProvider
}

export class OwnAgents {
  private readonly listed: Set<LocalAgentProvider>
  private readonly deps: LocalRuntimeControllerDeps
  private readonly host: OwnAgentHost
  private readonly fixed: boolean
  private userId: string | null = null
  /**
   * A provider that is not listed is only read, so the app can offer the computer's own sign-in.
   * `fixed`: an added agent's controller, which lists its one provider.
   */
  constructor(
    deps: LocalRuntimeControllerDeps,
    host: OwnAgentHost,
    fixed?: readonly LocalAgentProvider[],
  ) {
    this.deps = deps
    this.host = host
    this.fixed = fixed !== undefined
    this.listed = new Set(fixed)
  }

  readonly has = (provider: LocalAgentProvider) => this.listed.has(provider)

  /**
   * Reads the list. The first start that keeps one adopts the agents signed in on this computer.
   * On a person's computer it also adopts those already used, and OpenCode, which needs no
   * sign-in, only when used or set up.
   */
  async load(userId: string | null): Promise<void> {
    this.userId = userId
    if (this.fixed) return
    this.listed.clear()
    if (!userId) return
    const dir = userDir(this.deps.dataDir(), userId)
    let listed = readOwnAgents(dir)

    if (!listed) {
      const env = await this.deps.userEnv()
      const adopted = await Promise.all(
        LOCAL_AGENT_PROVIDERS.map(async (provider) => {
          // A Box's removal before the list left the sessions behind: there only a sign-in counts.
          if (!this.deps.ownsMachine) {
            if (usedAgent(dir, provider)) return true
            if (provider === 'opencode') return configuredOpenCode(dir)
          }
          const cli = await this.deps.probeCli(
            provider,
            env,
            prepareHomeFor(this.deps, provider, userId, env),
          )

          return cli.installed && cli.loggedIn === true
        }),
      )

      listed = LOCAL_AGENT_PROVIDERS.filter((_, index) => adopted[index])
      writeOwnAgents(dir, listed)
    }
    if (userId === this.userId) for (const provider of listed) this.listed.add(provider)
  }

  /** A request about the computer's own agent of a provider, which names it by its provider. */
  async request(method: OwnAgentMethod, provider: unknown, userId: string): Promise<unknown> {
    const agent = ownProvider(provider)

    if (method === 'remove') await this.remove(agent, userId)
    else if (method === 'reset') await this.reset(agent, userId)
    else if (method === 'adopt') await this.adopt(agent, userId)
    // A sign-in from Nuphos finished: listed signed in now rather than at the next check.
    else await this.host.refresh(false, [agent], true)

    return {}
  }

  private save(userId: string) {
    writeOwnAgents(userDir(this.deps.dataDir(), userId), this.listed)
  }

  /** Unlists the agent for good and deletes its home and sessions, never the computer's own login. */
  private async remove(provider: LocalAgentProvider, userId: string) {
    const dir = userDir(this.deps.dataDir(), userId)
    const env = await this.deps.userEnv()

    this.listed.delete(provider)
    this.save(userId)
    await this.host.whileStopped(provider, async () => {
      // Async: a home can hold many files, and a sync delete would stall the tunnel.
      await rm(path.join(dir, agentHomeName(provider)), { recursive: true, force: true })
      await rm(path.join(dir, `openab-home-${provider}`), { recursive: true, force: true })
      if (provider === 'claude-code') writeVaultRef(dir, null)
      if (isAgent(provider)) await this.deps.providerKeys?.delete(providerAccount(dir, provider))
      deleteOwnerLogin(this.deps, provider, env)
    })
    // Read the computer's own CLI again, so the app can offer its sign-in.
    await this.host.refresh(false, [provider])
  }

  /** Signs the agent out but keeps it: its settings, sessions and workspace stay. */
  private async reset(provider: LocalAgentProvider, userId: string) {
    const env = await this.deps.userEnv()
    const home =
      prepareHomeFor(this.deps, provider, userId, env) ??
      userDir(this.deps.dataDir(), userId, agentHomeName(provider))
    const left = await this.host.whileStopped(provider, () => {
      deleteAgentCredentials(provider, home)
      deleteOwnerLogin(this.deps, provider, env)

      return credentialsLeft(provider, home, this.deps)
    })

    await this.host.refresh(false, [provider])
    if (left) throw left
  }

  /** Lists the agent again with the sign-in the computer's own CLI has. */
  private async adopt(provider: LocalAgentProvider, userId: string) {
    if (!(await this.signedIn(provider, false))) throw new Error('The runtime is not signed in yet')
    this.listed.add(provider)
    this.save(userId)
    await this.host.refresh(true, [provider])
  }

  /** Checks an agent again, `restart` also restarting a listed one: whether it is signed in. */
  async signedIn(provider: LocalAgentProvider, restart: boolean): Promise<boolean> {
    await this.host.refresh(restart, [provider])
    const { cli } = this.host.state().agents[provider]

    return cli?.installed === true && cli.loggedIn === true
  }
}
