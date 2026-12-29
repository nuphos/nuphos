import { executable } from './agent-cli-apps.ts'
import { cliPath, LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { discoverModels, rereadModels } from './agent-models.ts'
import { runtimeStateOf, tunnelStatusOf } from './controller-status.ts'
import {
  applyProbedCli,
  freshAgent,
  HEALTHY_AFTER_MS,
  pauseAgent,
  prepareHomeFor,
  scheduleAgentRestart,
  saveCli,
  userDir,
  withAgentHome,
} from './controller-types.ts'
import { InstanceControllers } from './instance-controllers.ts'
import { startOpenab } from './openab-start.ts'
import { OwnAgents } from './own-agents.ts'
import { AGENT_HOME_UNAVAILABLE, INSTALL_HINT } from './providers.ts'
import { createUsageSampler } from './usage-sampler.ts'
import { withVaultToken } from './vault-token.ts'

import type { LocalAgentProvider } from './agent-cli.ts'
import type {
  Agent,
  LocalAgentRun,
  LocalRuntimeControllerDeps,
  LocalRuntimeState,
  RuntimeTunnel,
} from './controller-types.ts'

export class LocalRuntimeController {
  private readonly instances?: InstanceControllers
  private readonly own: OwnAgents
  private userId: string | null = null
  private readonly agents = Object.fromEntries(
    LOCAL_AGENT_PROVIDERS.map((provider) => [provider, freshAgent()]),
  ) as Record<LocalAgentProvider, Agent>
  private tunnel: RuntimeTunnel | undefined
  private readonly usage: ReturnType<typeof createUsageSampler>
  private online = false
  private superseded = false
  private revoked = false
  private readonly deps: LocalRuntimeControllerDeps
  private readonly providers: readonly LocalAgentProvider[]
  private requestedIdentity: string | undefined
  private revision = 0
  private endpoint: string | undefined
  private switching: Promise<unknown> = Promise.resolve()
  readonly whileStopped = <T>(provider: LocalAgentProvider, work?: () => Promise<T> | T) =>
    pauseAgent(this.agents[provider], this.reportChange, work)
  private readonly reportChange = (): void => {
    this.changed()
    this.tunnel?.sendStatus()
  }
  constructor(
    deps: LocalRuntimeControllerDeps,
    providers: readonly LocalAgentProvider[] = LOCAL_AGENT_PROVIDERS,
    isolated = false,
  ) {
    this.providers = providers
    this.deps = withVaultToken(deps, () => this.userId)
    this.own = new OwnAgents(this.deps, this, isolated ? providers : undefined)
    if (!isolated)
      this.instances = new InstanceControllers(
        deps,
        (childDeps, provider) => new LocalRuntimeController(childDeps, [provider], true),
        this.reportChange,
        { own: this.own },
      )
    const sampled = { ...withAgentHome(this.deps, () => this.userId), listed: this.own.has }

    this.usage = createUsageSampler(this.agents, sampled, () => this.tunnel?.sendStatus())
  }
  state(): LocalRuntimeState {
    return runtimeStateOf(
      this.deps,
      this.agents,
      this.online,
      this.superseded,
      this.userId,
      this.instances?.states(this.online),
      this.revoked,
      this.own.has,
    )
  }
  async setUser(userId: string | null): Promise<void> {
    const identity = JSON.stringify([this.deps.backendUrl, userId])

    if (identity !== this.requestedIdentity) this.revision += 1
    this.requestedIdentity = identity
    const revision = this.revision
    const switched = this.switching.then(() => this.switchTo(userId, revision))

    this.switching = switched.catch(() => {})
    await Promise.all(await switched)
  }
  private async switchTo(userId: string | null, revision: number): Promise<Promise<unknown>[]> {
    if (revision !== this.revision) return []
    const unchanged = userId === this.userId && this.deps.backendUrl === this.endpoint

    if (unchanged && (!userId || this.tunnel)) return []
    await this.shutdown()
    if (revision !== this.revision) return []
    this.userId = userId
    this.endpoint = this.deps.backendUrl
    const cached = userId ? this.deps.readCliCache(userId) : {}

    for (const provider of LOCAL_AGENT_PROVIDERS)
      this.agents[provider].cli = cached[provider] ?? null
    this.changed()
    await this.instances?.load(userId)
    await this.own.load(userId)
    if (!userId || revision !== this.revision) return []
    const launches = Promise.all(this.providers.map((provider) => this.launch(provider)))

    await this.deps.registerDevice().catch(() => {})
    if (revision === this.revision) this.openTunnel()

    return [launches]
  }
  /** Checks agents again; `signedIn` after a Nuphos sign-in, to read models without delaying its commit. */
  async refresh(restart = false, providers = this.providers, signedIn = false, ids?: string[]) {
    const userId = this.userId

    if (!userId) return this.state()
    const env = await this.deps.userEnv()
    const relaunch = new Set<LocalAgentProvider>()
    const adapters = this.deps.bundle()?.adapters

    await Promise.all(
      providers.map(async (provider) => {
        const agentHome = prepareHomeFor(this.deps, provider, userId, env)
        const cli = await this.deps.probeCli(provider, env, agentHome)

        if (userId !== this.userId) return
        const hint = this.own.has(provider) && adapters?.[provider] ? INSTALL_HINT[provider] : ''

        if (applyProbedCli(this.agents[provider], cli, hint)) relaunch.add(provider)
      }),
    )
    if (userId !== this.userId) return this.state()
    saveCli(this.deps, this.userId, this.agents)
    this.tunnel?.sendStatus()
    this.changed()
    await Promise.all(
      providers.map(async (provider) => {
        if (!this.own.has(provider)) return
        if (restart || relaunch.has(provider)) await this.launch(provider)
        else if (signedIn) void rereadModels(this.agents[provider])
      }),
    )
    // A read can take as long as the CLI does; a sign-in's commit waits for this check.
    for (const provider of this.providers) void this.usage.sample(provider)
    await this.instances?.refresh(restart, providers, ids)

    return this.state()
  }
  reconnect(): void {
    this.tunnel?.reconnectNow()
  }
  async shutdown(): Promise<void> {
    this.userId = null
    this.usage.stop()
    this.tunnel?.stop()
    this.tunnel = undefined
    this.online = false
    this.superseded = false
    this.revoked = false
    await Promise.all(this.providers.map((provider) => this.whileStopped(provider)))
    await this.instances?.shutdown()
  }
  private changed(): void {
    this.deps.onChange?.()
  }
  private openTunnel(): void {
    this.tunnel ??= this.deps.createTunnel(
      (provider, instanceId) =>
        instanceId !== undefined
          ? (this.instances?.runtime(instanceId, provider) ?? null)
          : this.runtimeForStream(provider),
      () => ({
        ...this.status(),
        ...(this.instances ? { instances: this.instances.status() } : {}),
      }),
      (connected, superseded, revoked = false) => {
        this.online = connected
        this.superseded = superseded
        this.revoked = revoked
        this.changed()
      },
      (request) => this.instanceRequest(request),
    )
    this.tunnel.start()
  }
  runtime(provider: LocalAgentProvider) {
    return this.agents[provider].runtime
  }
  /** The running agent, for a stream that asks for it. One whose CLI is missing or gone is looked
   *  for again (the Claude app deletes its old copy as it updates). */
  runtimeForStream(provider: LocalAgentProvider) {
    const agent = this.agents[provider]
    const path = cliPath(agent.cli)

    if (agent.cli?.installed !== false && (!path || executable(path))) return agent.runtime
    agent.recheck ??= this.launch(provider, true).finally(() => {
      agent.recheck = undefined
    })

    return null
  }
  status() {
    return tunnelStatusOf(this.agents, this.deps.backendUrl, this.own.has)
  }
  instanceRequest(request: unknown): Promise<unknown> {
    if (!this.instances) return Promise.reject(new Error('Instance management unavailable'))

    return this.instances.request(request, this.userId)
  }
  private async launch(provider: LocalAgentProvider, freshEnv = false): Promise<void> {
    const userId = this.userId

    if (!userId) return
    await this.whileStopped(provider)
    const agent = this.agents[provider]
    const generation = agent.generation
    const current = () => generation === agent.generation && userId === this.userId
    const adapter = this.deps.bundle()?.adapters[provider]

    if (!adapter) {
      agent.error = 'This build of Nuphos does not include this local runtime for this computer.'
      this.tunnel?.sendStatus()

      return
    }
    const env = await this.deps.userEnv(freshEnv)
    const probedAt = Date.now()

    if (!current()) return
    const agentHome = prepareHomeFor(this.deps, provider, userId, env)
    const cli = await this.deps.probeCli(provider, env, agentHome)

    if (!current()) return
    agent.cli = cli
    this.deps.log?.('local agent: CLI checked', { provider, ms: Date.now() - probedAt })
    saveCli(this.deps, this.userId, this.agents)
    this.changed()
    if (!this.own.has(provider)) return
    if (!agent.cli.installed) {
      agent.error = agent.cli.error ?? INSTALL_HINT[provider]
      this.tunnel?.sendStatus()
      this.changed()

      return
    }
    if (!agentHome) {
      agent.error = AGENT_HOME_UNAVAILABLE[provider]
      this.tunnel?.sendStatus()

      return
    }
    await this.startProcess({ provider, userId, cliPath: agent.cli.path, env, current, agentHome })
  }
  private async startProcess(run: LocalAgentRun): Promise<void> {
    const agent = this.agents[run.provider]
    const bundle = this.deps.bundle()
    const adapter = bundle?.adapters[run.provider]

    if (!bundle || !adapter) return
    const process = this.deps.createProcess()
    const workspace = userDir(this.deps.dataDir(), run.userId, 'workspace')

    agent.process = process
    agent.runtime = await startOpenab(this.deps, process, run, { bundle, adapter, workspace })
    const startedAt = Date.now()

    if (!run.current()) {
      await process.stop()

      return
    }
    if (!agent.runtime) {
      agent.error = 'The agent failed to start. The log on its computer says why.'
      this.tunnel?.sendStatus()
      this.changed()
      scheduleAgentRestart(agent, run, () => this.startProcess(run))

      return
    }
    agent.error = undefined
    this.tunnel?.sendStatus()
    this.changed()
    void this.usage.sample(run.provider)
    discoverModels(this.deps, run, agent, workspace, () => this.tunnel?.sendStatus())
    process.onExit((code) => {
      if (!run.current() || agent.process !== process) return
      this.deps.log?.('local agent: openab exited', { provider: run.provider, code })
      agent.runtime = null
      agent.error = 'The agent stopped unexpectedly and is being restarted.'
      this.tunnel?.sendStatus()
      this.changed()
      if (Date.now() - startedAt > HEALTHY_AFTER_MS) agent.restartAttempt = 0
      scheduleAgentRestart(agent, run, () => this.startProcess(run))
    })
  }
}
