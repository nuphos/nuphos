// The computer's own agents this host lists: one per provider, named by its provider, kept in
// agents.json until someone removes it. Added agents (instances.json) are named by an instance id.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'

import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { credentialsLeft, deleteAgentCredentials } from './agent-credentials.ts'
import { codexOwnerHome } from './agent-home.ts'
import { deleteOwnKeychainEntry } from './claude-keychain.ts'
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

type Inventory = { agents: LocalAgentProvider[]; removed: LocalAgentProvider[] }

/** The listed and the removed providers; undefined before the first start that keeps a list. */
export function readOwnAgents(dir: string): Inventory | undefined {
  try {
    const { agents, removed } = JSON.parse(readFileSync(path.join(dir, FILE), 'utf8')) as {
      agents?: unknown
      removed?: unknown
    }

    if (!Array.isArray(agents)) throw new Error('Invalid runtime inventory')
    const known = (list: unknown[]) =>
      LOCAL_AGENT_PROVIDERS.filter((provider) => list.includes(provider))

    return { agents: known(agents), removed: known(Array.isArray(removed) ? removed : []) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export function writeOwnAgents(
  dir: string,
  agents: Iterable<LocalAgentProvider>,
  removed: Iterable<LocalAgentProvider> = [],
): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, FILE)
  const inventory = { agents: [...agents], removed: [...removed] }

  writeFileSync(`${file}.tmp`, JSON.stringify(inventory), { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

/** openab maps an agent's sessions here, and leaves `{}` when it stops one that never had any. */
export function usedAgent(dir: string, provider: LocalAgentProvider) {
  const file = path.join(dir, `openab-home-${provider}`, '.openab', 'thread_map.json')

  return existsSync(file) && readFileSync(file, 'utf8').trim() !== '{}'
}

/** OpenCode runs signed out on its free models, so on a person's computer only a config Nuphos
 *  wrote, a custom provider's, says someone set it up. A Box's was installed for it. */
const configuredOpenCode = (dir: string) =>
  existsSync(path.join(dir, agentHomeName('opencode'), '.config', 'opencode', 'opencode.json'))

/** A Box's whole computer is Nuphos's, so its Codex login, which the agent's home links to, is
 *  Nuphos's to delete. On a person's computer it is their own CLI login: never touched. */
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
  /** Removed by someone, so a provider in the environment does not list them again. */
  private removed = new Set<LocalAgentProvider>()
  private readonly removals = new Map<string, Promise<void>>()
  private readonly deps: LocalRuntimeControllerDeps
  private readonly host: OwnAgentHost
  private readonly fixed: boolean
  private userId: string | null = null
  /** A provider that is not listed is only read, so the app can offer the computer's own sign-in.
   *  `fixed`: an added agent's controller, which lists its one provider. */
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

  /** Reads the list. The first start that keeps one adopts the agents signed in on this computer.
   *  Every start adopts those `nuphos agent` has a model provider for, unless someone removed them. */
  async load(userId: string | null): Promise<void> {
    this.userId = userId
    if (this.fixed) return
    this.listed.clear()
    this.removed.clear()
    if (!userId) return
    const dir = userDir(this.deps.dataDir(), userId)
    const kept = readOwnAgents(dir)
    const listed = new Set(kept?.agents)
    const removed = new Set(kept?.removed)
    const candidates = kept
      ? LOCAL_AGENT_PROVIDERS.filter(
          (provider) =>
            this.deps.hasHostProvider?.(provider) &&
            !listed.has(provider) &&
            !removed.has(provider),
        )
      : LOCAL_AGENT_PROVIDERS
    const adopted = await this.adoptable(dir, userId, candidates)

    for (const provider of adopted) listed.add(provider)
    if (!kept || adopted.length) writeOwnAgents(dir, listed, removed)
    if (userId !== this.userId) return
    for (const provider of listed) this.listed.add(provider)
    this.removed = removed
  }

  /**
   * The candidates to list: those signed in. On a person's computer also those already used, and
   * OpenCode, which needs no sign-in, only when used or set up.
   */
  private async adoptable(
    dir: string,
    userId: string,
    candidates: readonly LocalAgentProvider[],
  ): Promise<LocalAgentProvider[]> {
    if (!candidates.length) return []
    const env = await this.deps.userEnv()
    const adopted = await Promise.all(
      candidates.map(async (provider) => {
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

    return candidates.filter((_, index) => adopted[index])
  }

  /** A request about the computer's own agent of a provider, which names it by its provider. */
  async request(method: OwnAgentMethod, provider: unknown, userId: string): Promise<unknown> {
    const agent = ownProvider(provider)

    if (method === 'remove') await this.removeOnce(agent, userId)
    else if (method === 'reset') await this.reset(agent, userId)
    else if (method === 'adopt') await this.adopt(agent, userId)
    // A sign-in from Nuphos finished: listed signed in now rather than at the next check.
    else await this.host.refresh(false, [agent], true)

    return {}
  }

  private save(userId: string) {
    writeOwnAgents(userDir(this.deps.dataDir(), userId), this.listed, this.removed)
  }

  /** Runs `work` with the agent stopped, then reads the computer's own CLI again, for the app to
   *  offer its sign-in. A failure also starts the agent again, and that of `work` is reported. */
  private async stoppedThenRefresh<T>(provider: LocalAgentProvider, work: () => Promise<T>) {
    const refresh = () => this.host.refresh(false, [provider])
    const result = await this.host.whileStopped(provider, work).catch(async (error: unknown) => {
      await refresh().catch(() => null)
      throw error
    })

    await refresh()

    return result
  }

  /** A removal joins a running one of the same person and agent, as its own would see the agent
   *  half removed. Not once the agent was added back: that one needs a removal of its own. */
  private removeOnce(provider: LocalAgentProvider, userId: string) {
    const key = `${userId}/${provider}`
    const pending = this.listed.has(provider) ? undefined : this.removals.get(key)

    if (pending) return pending
    const latest = (): boolean => this.removals.get(key) === running
    const running: Promise<void> = this.remove(provider, userId, latest).finally(
      () => latest() && this.removals.delete(key),
    )

    this.removals.set(key, running)

    return running
  }

  /** Unlists the agent for good and deletes its home and sessions, never the computer's own login. */
  private async remove(provider: LocalAgentProvider, userId: string, latest: () => boolean) {
    const dir = userDir(this.deps.dataDir(), userId)

    // Unlisted before the stop: the backend does not save a later status that differs only in its
    // inventory. Nothing is awaited up to the stop, so a user switch waits for this removal.
    const wasListed = this.listed.delete(provider)

    await this.stoppedThenRefresh(provider, async () => {
      // First, and it can fail: then the agent keeps its files, listed unless removed again since.
      try {
        await deleteOwnKeychainEntry(provider, path.join(dir, agentHomeName(provider)))
      } catch (error) {
        if (wasListed && latest()) this.listed.add(provider)
        // A removal of another agent may have saved the list without this one.
        this.save(userId)
        throw error
      }
      this.removed.add(provider)
      this.save(userId)
      // Async: a home can hold many files, and a sync delete would stall the tunnel.
      await rm(path.join(dir, agentHomeName(provider)), { recursive: true, force: true })
      await rm(path.join(dir, `openab-home-${provider}`), { recursive: true, force: true })
      if (provider === 'claude-code') writeVaultRef(dir, null)
      if (isAgent(provider)) await this.deps.providerKeys?.delete(providerAccount(dir, provider))
      deleteOwnerLogin(this.deps, provider, await this.deps.userEnv())
    })
  }

  /** Signs the agent out but keeps it: its settings, sessions and workspace stay. */
  private async reset(provider: LocalAgentProvider, userId: string) {
    const env = await this.deps.userEnv()
    const home =
      prepareHomeFor(this.deps, provider, userId, env) ??
      userDir(this.deps.dataDir(), userId, agentHomeName(provider))
    const left = await this.stoppedThenRefresh(provider, async () => {
      // First, and it can fail: then nothing is signed out.
      await deleteOwnKeychainEntry(provider, home)
      deleteAgentCredentials(provider, home)
      deleteOwnerLogin(this.deps, provider, env)

      return credentialsLeft(provider, home, this.deps)
    })

    if (left) throw left
  }

  /** Lists the agent again with the sign-in the computer's own CLI has. */
  private async adopt(provider: LocalAgentProvider, userId: string) {
    if (!(await this.signedIn(provider, false))) throw new Error('The runtime is not signed in yet')
    if (userId !== this.userId) throw new Error('The signed-in user changed')
    this.listed.add(provider)
    this.removed.delete(provider)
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
