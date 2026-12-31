import path from 'node:path'

import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'

import type { AgentCliStatus, LocalAgentProvider } from './agent-cli.ts'
import type { AgentInstance } from './agent-instances.ts'
import type { LocalAgentLogin } from './agent-login.ts'
import type { LocalRuntimeBundle, LocalRuntimeLaunch } from './config.ts'
import type { CustomAgent } from './custom-agent.ts'
import type { CustomProvider, CustomProviderAgent, KeyStore } from './custom-provider.ts'
import type { LocalModelCatalog } from './model-probe.ts'
import type { SleepState } from './sleep-prevention.ts'
import type { LocalRuntimeTunnelStatus } from './tunnel-protocol.ts'
import type { LocalConnection } from './tunnel-streams.ts'
import type { ComputerVault } from './vault-token.ts'

export type LocalAgentState = {
  /** This build ships the agent for this platform. */
  available: boolean
  /** This computer lists it; one that is not is only read, for its own sign-in. */
  adopted: boolean
  /** Not listed, and the computer's own CLI has a sign-in it can be listed with. */
  adoptable?: true
  /** Its owner can use it from Nuphos right now. */
  online: boolean
  /** Why it cannot come online on its own; absent while it is on its way. */
  error?: string
  cli: AgentCliStatus | null
}

export type LocalRuntimeState = {
  instances?: (AgentInstance & LocalAgentState & { workspace: string | null })[]
  agents: Record<LocalAgentProvider, LocalAgentState>
  workspace: string | null
  /** Who this computer's agents belong to right now. */
  userId: string | null
  /** This computer's own connection to Nuphos, while someone is signed in. */
  connection?: LocalConnection
}

/** Desktop IPC contract, including account login and device-local sleep state. */
export type LocalRuntimeViewState = LocalRuntimeState & {
  detectionDisabled?: boolean
  deviceId: string
  /** The ids this machine runs Nuphos as (device-identity.ts). */
  machineDeviceIds: string[]
  sleepPrevention: SleepState
  /** This account's own model providers; the keys stay in the credential store. */
  customProviders?: Partial<Record<CustomProviderAgent, CustomProvider>>
  /** This computer's custom ACP agent, as its owner set it. */
  customAgent?: CustomAgent
  /** Whether the owner may set it from another device. */
  customAgentRemote?: boolean
  /** Each added OpenCode's own provider, by instance id. */
  instanceProviders?: Record<string, CustomProvider>
  claudeLogin: ReturnType<LocalAgentLogin['state']>
  codexLogin: ReturnType<LocalAgentLogin['state']>
}

export type RunningRuntime = {
  port: number
  authKey: string
  controlKey: string
  pid?: number
  scope?: string
  provider?: LocalAgentProvider
}

export type OpenabProcessOptions = Omit<LocalRuntimeLaunch, 'port' | 'authKey'> & {
  logDir: string
}

export type RuntimeProcess = {
  start(options: OpenabProcessOptions): Promise<RunningRuntime>
  stop(): Promise<void>
  onExit(listener: (code: number | null) => void): () => void
}

export type RuntimeTunnel = {
  start(): void
  stop(): void
  sendStatus(): void
  reconnectNow(): void
}

export type ProbeModelsRun = {
  provider: LocalAgentProvider
  workspace: string
  env: NodeJS.ProcessEnv
  cliPath: string
  agentHome: string
}

export type LocalRuntimeControllerDeps = {
  bundle: () => LocalRuntimeBundle | null
  dataDir: () => string
  nodeExecPath: string
  /** Where this app reaches Nuphos; the agents on this computer use the same address. */
  backendUrl: string
  /** `fresh` reads the shell again instead of reusing what it said when the app started. */
  userEnv: (fresh?: boolean) => Promise<NodeJS.ProcessEnv>
  /** What is shared with this computer through the Vault; an added Claude Code agent can sign in with a token from it. */
  vault?: ComputerVault
  probeCli: (
    provider: LocalAgentProvider,
    env: NodeJS.ProcessEnv,
    agentHome: string | undefined,
  ) => Promise<AgentCliStatus>
  /** Asks the provider what is left of this computer's account; undefined when
   *  it cannot say, which leaves the last reading in place. */
  readUsage: (provider: LocalAgentProvider, env: NodeJS.ProcessEnv) => Promise<unknown>
  /** The last probe per provider, so a restart shows the agents before the CLIs answer again. */
  readCliCache: (userId: string) => Partial<Record<LocalAgentProvider, AgentCliStatus>>
  writeCliCache: (userId: string, cli: Partial<Record<LocalAgentProvider, AgentCliStatus>>) => void
  /** Anything in `state()` changed. */
  onChange?: () => void
  /** A home holding only the user's login; undefined when it cannot be made. */
  prepareAgentHome: (
    provider: LocalAgentProvider,
    userDir: string,
    workspace: string,
    env: NodeJS.ProcessEnv,
  ) => string | undefined
  /** Makes sure the backend knows this device before its tunnel connects. */
  registerDevice: () => Promise<void>
  createProcess: () => RuntimeProcess
  /** Asks an adapter which models it offers, without starting a conversation. */
  probeModels: (run: ProbeModelsRun) => Promise<LocalModelCatalog>
  createTunnel: (
    runtime: (provider: LocalAgentProvider, instanceId?: string) => RunningRuntime | null,
    status: () => LocalRuntimeTunnelStatus,
    onChange: (connected: boolean, superseded: boolean, revoked?: boolean) => void,
    instances?: (request: unknown) => Promise<unknown>,
  ) => RuntimeTunnel
  log?: (message: string, data?: Record<string, unknown>) => void
  /** The vendor's installer an added agent missing its CLI runs once; `installAgentCli` unless replaced. */
  installCli?: (provider: LocalAgentProvider, env: NodeJS.ProcessEnv) => Promise<void>
  /** Whether `nuphos agent` gets this agent's model provider from its environment. */
  hasHostProvider?: (provider: LocalAgentProvider) => boolean
  /** Whether this Claude Code home starts with the terminal's gateway (owner-gateway.ts). */
  hasOwnerGateway?: (agentHome: string) => boolean
  /** A Box: Nuphos owns the whole computer, so its default agents' logins are Nuphos's
   *  to delete. A person's computer never removes them; their CLIs keep their logins. */
  ownsMachine?: boolean
  /** Where custom providers' keys are kept; an added OpenCode's goes with it. */
  providerKeys?: KeyStore
}

export type Agent = {
  process?: RuntimeProcess
  runtime: RunningRuntime | null
  cli: AgentCliStatus | null
  /** The provider's own usage body, kept across a refusal until a newer one
   *  arrives, with the instant this computer read it. */
  usage?: unknown
  usageAt?: string
  models?: LocalModelCatalog
  error?: string
  restartAttempt: number
  restartTimer?: ReturnType<typeof setTimeout>
  generation: number
  /** The look for a CLI that was missing, while it runs. */
  recheck?: Promise<void>
  /** A reset holding the agent stopped: nothing starts it before this settles. */
  paused?: Promise<unknown>
  /** The last model read, which runs the agent's CLI on its home. */
  probing?: Promise<unknown>
}

export function userDir(dataDir: string, userId: string, ...parts: string[]): string {
  return path.join(dataDir, 'users', userId, ...parts)
}

export function saveCli(
  deps: Pick<LocalRuntimeControllerDeps, 'writeCliCache'>,
  userId: string | null,
  agents: Record<LocalAgentProvider, Agent>,
): void {
  if (userId) deps.writeCliCache(userId, knownCli(agents))
}

export const RESTART_BACKOFF_MS = [1_000, 2_000, 5_000, 15_000, 30_000]
/** Matches the hold Nuphos keeps on a provider's answer: sampling faster would
 *  spend this person's rate limit on numbers that have not moved. */
export const USAGE_SAMPLE_MS = 600_000
export const USAGE_SIGN_IN_FLOOR_MS = 30_000
export const HEALTHY_AFTER_MS = 60_000
export function freshAgent(): Agent {
  return { runtime: null, cli: null, restartAttempt: 0, generation: 0 }
}

export function knownCli(
  agents: Record<LocalAgentProvider, Agent>,
): Partial<Record<LocalAgentProvider, AgentCliStatus>> {
  return Object.fromEntries(
    LOCAL_AGENT_PROVIDERS.flatMap((provider) => {
      const cli = agents[provider].cli

      return cli ? [[provider, cli]] : []
    }),
  )
}

export type LocalAgentRun = Omit<ProbeModelsRun, 'workspace'> & {
  userId: string
  current: () => boolean
}

export function prepareHomeFor(
  deps: LocalRuntimeControllerDeps,
  provider: LocalAgentProvider,
  id: string,
  env: NodeJS.ProcessEnv,
) {
  return deps.prepareAgentHome(
    provider,
    userDir(deps.dataDir(), id),
    userDir(deps.dataDir(), id, 'workspace'),
    env,
  )
}

/** Deps that prepare an agent's home for the signed-in user, if any. */
export const withAgentHome = (deps: LocalRuntimeControllerDeps, userId: () => string | null) => ({
  ...deps,
  agentHome: (provider: LocalAgentProvider, env: NodeJS.ProcessEnv) => {
    const id = userId()

    return id ? prepareHomeFor(deps, provider, id, env) : undefined
  },
})

export function scheduleAgentRestart(
  agent: Agent,
  run: LocalAgentRun,
  start: () => Promise<void>,
): void {
  const delay = RESTART_BACKOFF_MS[Math.min(agent.restartAttempt, RESTART_BACKOFF_MS.length - 1)]

  agent.restartAttempt += 1
  agent.restartTimer = setTimeout(() => {
    if (run.current()) void start()
  }, delay)
}

/**
 * Stops the agent, then runs `work` with it stopped and its CLI no longer running a model read,
 * which could save a login again. Each waits for the one before, so a launch that stops the
 * agent first starts nothing before `work` is done. It stays stopped until the next launch.
 */
export function pauseAgent<T>(
  agent: Agent,
  changed: () => void,
  work?: () => Promise<T> | T,
): Promise<T | undefined> {
  const done = (agent.paused ?? Promise.resolve()).then(async () => {
    await stopAgentProcess(agent, changed)
    if (!work) return undefined
    await agent.probing?.catch(() => {})

    return work()
  })

  agent.paused = done.catch(() => {})

  return done
}

export async function stopAgentProcess(agent: Agent, changed: () => void): Promise<void> {
  agent.generation += 1
  clearTimeout(agent.restartTimer)
  agent.runtime = null
  agent.models = undefined
  agent.error = undefined
  const process = agent.process

  agent.process = undefined
  changed()
  await process?.stop()
}

/** Records a refreshed CLI probe, updating any stopped probe error; returns whether an owned agent should (re)launch. */
export function applyProbedCli(
  agent: Agent,
  cli: AgentCliStatus,
  installHint?: string,
  keepRunning?: boolean,
): boolean {
  // With a host provider, the periodic check also reaches working agents. An install replacing the
  // CLI takes it away for a moment, which must not stop one.
  if (keepRunning && agent.process && !cli.installed) return false
  // What an agent is started with: its CLI, and any provider it is given.
  const startsWith = (of?: AgentCliStatus | null) =>
    of?.installed ? `${of.path}\n${of.customProvider ?? ''}` : undefined
  const moved = startsWith(agent.cli) !== startsWith(cli)

  agent.cli = cli
  if (installHint && !cli.installed && !agent.process) agent.error = cli.error ?? installHint

  return moved || (!agent.process && cli.installed)
}
