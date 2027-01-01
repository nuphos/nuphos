import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { app, BrowserWindow, powerMonitor, shell } from 'electron'

import { createDockTerminalStream } from '../../agent/dock-terminal.ts'
import { logLocalTool } from '../../agent/local-exec.ts'
import { apiUrl, deviceRegistrationAllowed } from '../../api-endpoint.ts'
import { authSession } from '../../auth-session.ts'
import { backendProxyEnv, keepBackendProxyIn } from '../../backend-socket.ts'
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_VALUE } from '../../client-version.ts'
import { resolveShellEnv } from '../../shell-env.ts'
import { encrypts } from '../../vault/conversation.ts'
import { keysFor } from '../../vault/held-keys.ts'
import { leftAloneDir } from '../app-paths.ts'
import { readAutoInstall, writeAutoInstall } from '../auto-update-electron.ts'
import { dialDeviceTunnel, syncDeviceRegistration } from '../device-controller.ts'
import { readDeviceIdentity, thisMachineDeviceIds } from '../device-identity.ts'
import { readDeviceMetrics } from '../device-metrics.ts'
import { isDev } from '../env.ts'
import { getUpdaterState, installUpdate, readyUpdate, watchUpdater } from '../updater.ts'

import { loadLocatedClis, locateCliByHand } from './agent-cli-located.ts'
import { readAgentUsage } from './agent-cli-usage.ts'
import { probeAgentCli } from './agent-cli.ts'
import { prepareAgentHome } from './agent-home.ts'
import { antigravityLoginFor } from './agent-login-terminal.ts'
import { npmAgentUpdate } from './agent-update-request.ts'
import { appUpdateStatus, appUpdateTunnel, onAppUpdateChange } from './app-update-request.ts'
import { localFileConnectors } from './attachment-stream.ts'
import { browserStreams } from './browser-streams.ts'
import { readCliCache, writeCliCache } from './cli-cache.ts'
import { readBundle } from './config.ts'
import { LocalRuntimeController } from './controller.ts'
import { localToolStreams } from './cua-stream.ts'
import { announceCustomAgent } from './custom-agent-notice.ts'
import { remoteCustomAgent } from './custom-agent-request.ts'
import { withCustomAgentLaunch, withCustomAgentStatus } from './custom-agent.ts'
import { localProviders, withProviderKey, withProviderStatus } from './custom-provider-local.ts'
import { desktopVault } from './desktop-vault-tokens.ts'
import { watchDevBundle } from './dev-bundle.ts'
import { tunnelUrlFor } from './device-credential.ts'
import { startDiskMaintenance } from './disk-usage.ts'
import { localLogins } from './local-logins.ts'
import { askAccessibility, macScreenApp } from './mac-screen-app.ts'
import { hostMemoryProtection } from './memory-protection.ts'
import { bundledModelProbe } from './model-probe.ts'
import { OpenabProcess } from './openab-process.ts'
import { withOwnerGateway } from './owner-gateway.ts'
import { providerKeys } from './provider-keys.ts'
import { runtimeSockets } from './runtime-socket.ts'
import * as sleep from './sleep-prevention-electron.ts'
import { RuntimeTunnelClient } from './tunnel-client.ts'

import type { AccountContext } from '../../auth-session.ts'
import type { LocalAgentProvider } from './agent-cli.ts'
import type { LocalRuntimeBundle } from './config.ts'
import type {
  LocalRuntimeControllerDeps,
  LocalRuntimeState,
  LocalRuntimeViewState,
} from './controller-types.ts'

const dataDir = () => path.join(app.getPath('userData'), 'local-runtime')
const devBuild = () => !app.isPackaged && !process.env.NUPHOS_LOCAL_RUNTIME_DIR

export function bundleRoot(): string {
  if (process.env.NUPHOS_LOCAL_RUNTIME_DIR) return process.env.NUPHOS_LOCAL_RUNTIME_DIR
  if (app.isPackaged) return path.join(process.resourcesPath, 'local-runtime')

  const platform = `${process.platform}-${process.arch}`

  return path.join(app.getAppPath(), 'build', 'local-runtime', platform)
}

const findBundle = (): LocalRuntimeBundle | null => readBundle(bundleRoot())
const providers = localProviders(dataDir, providerKeys, () => controller)

export async function userEnv(fresh?: boolean): Promise<NodeJS.ProcessEnv> {
  return { ...process.env, ...((await resolveShellEnv(fresh)) ?? {}), ...backendProxyEnv() }
}

function broadcastState(): void {
  const state = getLocalRuntimeState()

  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('localRuntime:state', state)
}

const sendStatus = () => tunnel?.sendStatus()
// On a Mac, its owner can watch the Mac's own screen (mac-screen.ts).
const macScreen = macScreenApp(dataDir(), bundleRoot, sendStatus)
const memoryGuard = hostMemoryProtection(dataDir, sendStatus, { log: logLocalTool })
// Whoever manages this computer updates one of its agent CLIs from another (agent-update-request.ts).
const agentUpdates = npmAgentUpdate(userEnv, () => controller, sendStatus)

export const remoteAgent = remoteCustomAgent(dataDir, () => controller, {
  switched: [sendStatus, broadcastState],
  added: announceCustomAgent,
})
let tunnel: RuntimeTunnelClient | undefined

const controllerDeps: LocalRuntimeControllerDeps = {
  bundle: findBundle,
  dataDir,
  nodeExecPath: process.execPath,
  get backendUrl() {
    return apiUrl()
  },
  userEnv,
  vault: desktopVault(() => readDeviceIdentity().deviceId),
  probeCli: withCustomAgentStatus(withProviderStatus(probeAgentCli, providerKeys)),
  readUsage: readAgentUsage,
  readCliCache: (userId) => readCliCache(dataDir(), userId),
  writeCliCache: (userId, cli) => writeCliCache(dataDir(), userId, cli),
  onChange: broadcastState,
  prepareAgentHome,
  registerDevice: () => syncDeviceRegistration(),
  createProcess: () => withCustomAgentLaunch(withProviderKey(new OpenabProcess(), providerKeys)),
  probeModels: bundledModelProbe(findBundle, providerKeys),
  providerKeys,
  createTunnel: (runtime, runtimeStatus, onChange, agentInstances) => {
    const [agentStatus, agentRequests] = agentUpdates.wrap(
      ...remoteAgent.wrap(...providers.tunnel(runtimeStatus, agentInstances)),
    )
    // Whoever manages it updates this Nuphos from another computer (app-update-request.ts).
    const upd = appUpdateTunnel(agentStatus, agentRequests, {
      version: () => app.getVersion(),
      state: getUpdaterState,
      ready: readyUpdate,
      install: installUpdate,
      autoInstall: { read: readAutoInstall, write: writeAutoInstall },
      changed: sendStatus,
    })
    const [status, instances] = memoryGuard.wrap(runtime, runtimeStatus, upd.status, upd.instances)

    tunnel = new RuntimeTunnelClient({
      instances,
      sampleMetrics: readDeviceMetrics,
      activity: sleep.taskActivity,
      connectBackend: (reclaim) => {
        if (!deviceRegistrationAllowed(isDev))
          throw new Error('Development builds do not register computers with Nuphos Cloud')
        const { api, token } = authSession.context()

        if (!token) throw new Error('Not signed in')

        return dialDeviceTunnel(tunnelUrlFor(api, readDeviceIdentity().deviceId, reclaim), {
          authorization: `Bearer ${token}`,
          [CLIENT_VERSION_HEADER]: CLIENT_VERSION_VALUE,
        })
      },
      ...localFileConnectors(() => controller.state(), bundleRoot()),
      ...localToolStreams(bundleRoot(), askAccessibility),
      ...browserStreams,
      connectTerminal: createDockTerminalStream,
      ...runtimeSockets(keysFor, dataDir(), () => readDeviceIdentity().deviceId, runtime, encrypts),
      status,
      onChange,
      ...macScreen.deps(status, () => controller.state().userId, instances),
    })

    return tunnel
  },
  log: logLocalTool,
}
const controller: LocalRuntimeController = new LocalRuntimeController(
  withOwnerGateway(controllerDeps),
)

// The tunnel status names the app's update: announce a change, not every progress tick.
watchUpdater(
  onAppUpdateChange(() => appUpdateStatus(app.getVersion(), getUpdaterState()), sendStatus),
)

export const adoptLocalAgent = (provider: unknown) =>
  controller.instanceRequest({ method: 'adopt', provider }).then(getLocalRuntimeState)

const logins = localLogins({
  changed: broadcastState,
  refresh: (provider, restart) => controller.refresh(restart, [provider]),
  adopt: adoptLocalAgent,
  userId: () => controller.state().userId,
  userEnv,
  userDir: (userId) => path.join(dataDir(), 'users', userId),
  ownerHome: () => app.getPath('home'),
  bundleRoot,
})

export const submitLocalClaudeLoginCode = (code: unknown) => logins.submitClaudeCode(code)
export const applyLocalApiKey = (provider: unknown, key: unknown) =>
  logins.applyApiKey(provider, key)
export const startLocalClaudeLogin = () => logins.start('claude-code')
export const startLocalCodexLogin = () => logins.start('codex')
export const cancelLocalClaudeLogin = () => logins.cancel('claude-code')
export const cancelLocalCodexLogin = () => logins.cancel('codex')

/** Keeps a CLI the person picked by hand as `provider`'s, when it runs. */
export const locateAgent = (provider: LocalAgentProvider, file: string) =>
  locateCliByHand(dataDir(), provider, file)

/** The runtime follows the signed-in account: any change of session stops it first. */
export function initLocalRuntime(): void {
  keepBackendProxyIn(path.join(dataDir(), 'backend-proxy'))
  loadLocatedClis(dataDir())
  sleep.initSleepPrevention(broadcastState)
  // One pass on its own, well after launch: the size of the workspace is worth
  // knowing, and not worth slowing a start for.
  startDiskMaintenance({
    workspaces: () => {
      const state = controller.state()

      return [
        ...(state.workspace ? [state.workspace] : []),
        ...(state.instances ?? []).flatMap((instance) =>
          instance.workspace ? [instance.workspace] : [],
        ),
      ]
    },
    leftAlone: leftAloneDir,
    log: logLocalTool,
  })
  // A new backend always comes with a new session, so this one subscription
  // also follows the endpoint.
  const follow = (account: Pick<AccountContext, 'token' | 'userId'>) => {
    const userId = account.token && deviceRegistrationAllowed(isDev) ? account.userId : null

    if (userId !== controller.state().userId) {
      cancelLocalClaudeLogin()
      cancelLocalCodexLogin()
    }
    void controller.setUser(userId)
  }

  authSession.subscribe(follow)
  follow(authSession.context())
  if (devBuild()) watchDevBundle(bundleRoot(), () => void controller.refresh(true))
  powerMonitor.on('resume', () => {
    broadcastState()
    controller.reconnect()
  })
  powerMonitor.on('unlock-screen', () => controller.reconnect())
}

export function stopLocalRuntime(): Promise<void> {
  memoryGuard.stop()
  sleep.stopSleepPrevention()
  cancelLocalClaudeLogin()
  cancelLocalCodexLogin()

  return controller.shutdown()
}

export function getLocalRuntimeState(): LocalRuntimeViewState {
  const state = controller.state()

  return {
    ...state,
    detectionDisabled: !deviceRegistrationAllowed(isDev),
    sleepPrevention: sleep.sleepState(),
    claudeLogin: logins.state('claude-code'),
    codexLogin: logins.state('codex'),
    deviceId: readDeviceIdentity().deviceId,
    machineDeviceIds: thisMachineDeviceIds(),
    ...(state.userId ? providers.of(state.userId) : {}),
  }
}

/** Saves this computer's custom agent, or with null removes it, then restarts it. */
export const setLocalCustomAgent = (value: unknown) => providers.setAgent(value)

/** Saves a provider for one agent, or with null removes it, then restarts that agent. */
export async function setLocalCustomProvider(
  provider: unknown,
  value: unknown,
  instanceId?: unknown,
): Promise<LocalRuntimeState> {
  await providers.set(provider, value, instanceId)

  return getLocalRuntimeState()
}

/** Tests a provider for one agent with one request, before or without saving it. */
export const checkLocalCustomProvider = providers.check

export const antigravityLogin = (instanceId?: string) =>
  antigravityLoginFor(controllerDeps, controller.state(), instanceId)

export async function refreshLocalRuntime(): Promise<LocalRuntimeState> {
  await controller.refresh()

  return getLocalRuntimeState()
}

export async function openLocalRuntimeWorkspace(): Promise<void> {
  const { workspace } = controller.state()

  if (!workspace) return
  mkdirSync(workspace, { recursive: true })
  await shell.openPath(workspace)
}
