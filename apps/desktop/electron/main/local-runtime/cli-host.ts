// `nuphos agent`: local agents on Node beside the staged openab, without Electron.

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { setGlobalDispatcher } from 'undici'

import { callJson, setTokenSource } from '../../agent/http.ts'
import { apiUrl } from '../../api-endpoint.ts'
import { dialBackend } from '../../backend-socket.ts'
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_VALUE } from '../../client-version.ts'
import {
  defaultDeviceLabel,
  machineModel,
  parseDeviceIdentity,
  readMachineKey,
  stableDeviceId,
} from '../device-identity-core.ts'
import { readDeviceMetrics } from '../device-metrics.ts'

import { readAgentUsage } from './agent-cli-usage.ts'
import { probeAgentCli } from './agent-cli.ts'
import { prepareAgentHome } from './agent-home.ts'
import { npmAgentUpdate } from './agent-update-request.ts'
import { withE2eStagedUpdate } from './app-update-request.ts'
import { localFileConnectors } from './attachment-stream.ts'
import { cliAutoUpdate } from './cli-auto-update.ts'
import { cliBrowser } from './cli-browser.ts'
import { readCliCache, writeCliCache } from './cli-cache.ts'
import { findBrowser } from './cli-chromium.ts'
import { cliCustomAgent } from './cli-custom-agent.ts'
import {
  cliSessionToken,
  formatRuntimeSummary,
  hostOwner,
  readCliConfig,
  watchRefreshTargets,
} from './cli-host-session.ts'
import { signInClaude } from './cli-sign-in.ts'
import { cliTeamKeys } from './cli-team-keys.ts'
import { readBundle } from './config.ts'
import { LocalRuntimeController } from './controller.ts'
import { localToolStreams } from './cua-stream.ts'
import { withCustomAgentLaunch, withCustomAgentStatus } from './custom-agent.ts'
import { enableDesktopPool, watchDesktops } from './desktop-pool.ts'
import { deviceCredentialFor, exitRevoked, ownsMachine, tunnelUrlFor } from './device-credential.ts'
import { envProxy } from './env-proxy.ts'
import { withHostProvider } from './host-provider.ts'
import { cliMacScreenHost, enableMacScreen, macScreenDeps } from './mac-screen.ts'
import { hostMemoryProtection } from './memory-protection.ts'
import { bundledModelProbe } from './model-probe.ts'
import { OpenabProcess } from './openab-process.ts'
import { withOwnerGateway } from './owner-gateway.ts'
import { poolDesktops } from './pool-desktops.ts'
import { pixelPeers } from './rtc-host.ts'
import { runtimeSockets } from './runtime-socket.ts'
import { RuntimeTunnelClient } from './tunnel-client.ts'
import { agentHostDeps } from './vault-token.ts'

import type { DeviceIdentity } from '../device-identity-core.ts'
import type { Instances } from './app-update-request.ts'
import type { LocalRuntimeTunnelStatus } from './tunnel-protocol.ts'

const proxy = envProxy(process.env)

if (proxy) setGlobalDispatcher(proxy) // Before the join, the host's first call to the backend.
const bundleRoot = process.env.NUPHOS_LOCAL_RUNTIME_DIR ?? path.dirname(process.argv[1] ?? '.')
const dataDir = process.env.NUPHOS_AGENT_HOME ?? ''

if (!dataDir) {
  console.error('NUPHOS_AGENT_HOME is not set; run this through `nuphos agent`.')
  process.exit(1)
}

function deviceIdentity(): DeviceIdentity {
  const file = path.join(dataDir, 'device-identity.json')

  try {
    const saved = parseDeviceIdentity(readFileSync(file, 'utf8'))

    if (saved) return saved
  } catch {
    // None yet.
  }
  const key = readMachineKey()
  const identity = {
    deviceId: key ? stableDeviceId(key, 'cli') : randomUUID(),
    label: defaultDeviceLabel(),
    createdAt: new Date().toISOString(),
  }

  mkdirSync(dataDir, { recursive: true })
  writeFileSync(file, JSON.stringify(identity), { mode: 0o600 })

  return identity
}

const device = deviceIdentity()
const bundle = () => readBundle(bundleRoot)
const log = (message: string, data?: Record<string, unknown>) => {
  if (process.env.NUPHOS_DEBUG) console.error(`[agent] ${message}`, data ?? '')
}
let lastSummary = ''
let stopping = false
let tunnel: RuntimeTunnelClient | undefined

// From `nuphos agent` (the keychain trusts the CLI, not node); kept from the agents.
const launchToken = process.env.NUPHOS_SESSION_TOKEN || null

delete process.env.NUPHOS_SESSION_TOKEN
const launch = { token: launchToken, keychainAccount: readCliConfig()?.keychainAccount }
const currentToken = () => cliSessionToken(readCliConfig(), launch)

setTokenSource(() => Promise.resolve(currentToken())) // API calls go out with the session.
// e2e stands a fake Mac screen host in here (scripts/e2e/fake-mac-screen-host.mjs), on any computer.
const screenPlatform = process.env.NUPHOS_E2E_MAC_SCREEN_HOST ? 'darwin' : process.platform
// A Linux computer with Xvnc, XFCE and open-computer-use gives its sessions one desktop (see desktop-session.mjs).
const desktopPool = screenPlatform === 'darwin' ? null : enableDesktopPool(bundleRoot, dataDir)
const desktopWrapper = path.join(bundleRoot, 'desktop-session.mjs')

if (desktopPool) console.log('Sessions share this computer’s desktop.')
const cli = process.env.NUPHOS_CLI_EXE || 'nuphos'
const deviceCredential = await deviceCredentialFor({
  dataDir,
  apiUrl: apiUrl(),
  label: device.label,
  joinToken: process.env.NUPHOS_JOIN_TOKEN?.trim() || undefined,
  headers: { [CLIENT_VERSION_HEADER]: CLIENT_VERSION_VALUE },
  vaultCli: cli,
})
const deviceId = deviceCredential?.deviceId ?? device.deviceId
// Signed out or signed in again since (the token changed): the agents stop.
const signedIn = deviceCredential ? null : currentToken()
const resolved = deviceCredential
  ? { userId: deviceCredential.userId }
  : hostOwner(
      signedIn ? await callJson<{ id?: string }>('GET', '/auth/me').catch(() => null) : null,
    )

if ('error' in resolved) {
  console.error(resolved.error)
  process.exit(1)
}
const owner = resolved.userId

if (!bundle()) {
  console.error(`No local runtime bundle at ${bundleRoot}.`)
  process.exit(1)
}

const deps: ConstructorParameters<typeof LocalRuntimeController>[0] = {
  bundle,
  ownsMachine: ownsMachine(deviceCredential),
  dataDir: () => dataDir,
  nodeExecPath: process.execPath,
  backendUrl: apiUrl(),
  ...agentHostDeps(deviceCredential),
  probeCli: withCustomAgentStatus(probeAgentCli),
  readUsage: readAgentUsage,
  readCliCache: (userId) => readCliCache(dataDir, userId),
  writeCliCache: (userId, cli) => writeCliCache(dataDir, userId, cli),
  onChange: report,
  prepareAgentHome: (p, u, w, e) => prepareAgentHome(p, u, w, e, !ownsMachine(deviceCredential)),
  registerDevice: async () => {
    if (deviceCredential) return
    await callJson('PUT', '/agent/devices', {
      deviceId: device.deviceId,
      label: device.label,
      platform: process.platform,
      model: await machineModel(),
      allowLocalExec: true,
    })
  },
  createProcess: () => withCustomAgentLaunch(new OpenabProcess()),
  probeModels: bundledModelProbe(bundle),
  createTunnel: withE2eStagedUpdate(stop, (runtime, runtimeStatus, onChange, runtimeInstances) => {
    const custom = customAgent.wrap(runtimeStatus, runtimeInstances)
    const [agentStatus, agentInstances] = agentUpdates.wrap(...custom)
    const [autoStatus, autoInstances] = autoUpdate.wrap(agentStatus, agentInstances)
    const [status, instances] = memoryGuard.wrap(runtime, runtimeStatus, autoStatus, autoInstances)

    tunnel = new RuntimeTunnelClient({
      instances,
      activity: autoUpdate.activity,
      sampleMetrics: readDeviceMetrics,
      connectBackend: (reclaim) => {
        const fresh = deviceCredential?.credential ?? currentToken()

        if (!fresh || (!deviceCredential && fresh !== signedIn)) throw new Error('Signed out')

        const headers = {
          authorization: `Bearer ${fresh}`,
          [CLIENT_VERSION_HEADER]: CLIENT_VERSION_VALUE,
        }

        // A 404, or for a device credential a 401, is a computer removed while its tunnel was
        // down; one removed while it is up hears 4003. Either way it stops (#7462).
        return dialBackend(tunnelUrlFor(apiUrl(), deviceId, reclaim), headers, (refused) => {
          if (refused === 404 || (deviceCredential && refused === 401)) removed()
        })
      },
      onRevoked: removed,
      ...localFileConnectors(() => controller.state(), bundleRoot),
      ...localToolStreams(bundleRoot),
      ...cliBrowser(dataDir, findBrowser(), desktopPool),
      // An encrypted team's turns open with the team key this computer was approved for.
      teamKeys: cliTeamKeys(cli),
      connectRuntime: runtimeSockets(cliTeamKeys(cli), runtime),
      status,
      onChange: (connected, superseded, revoked) => {
        onChange(connected, superseded, revoked)
        if (superseded) void controller.shutdown().then(() => exitRevoked(dataDir))
      },
      ...desktops(status, instances),
    })

    return tunnel
  }),
  log,
}
// The operator's own model provider, from this process's environment (host-provider.ts).
const controller = new LocalRuntimeController(
  withHostProvider(process.env, ownsMachine(deviceCredential) ? deps : withOwnerGateway(deps)),
)

/** Removed from Nuphos: it stops for good, and `nuphos agent` adds a signed-in one back. */
function removed() {
  void controller.shutdown().then(() => exitRevoked(undefined, !deviceCredential))
}

const sendStatus = () => tunnel?.sendStatus()

// A desktop appearing or going changes the status; the pool directory says when.
if (desktopPool) watchDesktops(desktopPool, sendStatus)
// A Mac, or Linux on X11 with no desktop pool, shows its own screen (mac-screen.ts).
const macScreen = enableMacScreen(dataDir, sendStatus, screenPlatform)
const macScreenHost = cliMacScreenHost(bundleRoot, () => owner)
// A desktop pool's screens go over WebRTC once rtc-host has OpenH264 (rtc-host.ts).
const poolPeers = desktopPool
  ? pixelPeers(path.join(bundleRoot, 'rtc-host'), path.join(dataDir, 'openh264'), sendStatus)
  : () => undefined
// Keeps this computer's Nuphos and agent CLIs current when idle, and updates a CLI on request.
const agentUpdates = npmAgentUpdate(deps.userEnv, () => controller, sendStatus)
const customAgent = cliCustomAgent(dataDir, () => controller, sendStatus)
const autoUpdate = cliAutoUpdate(apiUrl, sendStatus, agentUpdates.updateOutdated)
const memoryGuard = hostMemoryProtection(() => dataDir, sendStatus, { log })

/** The tunnel's desktops, whose holders ride along with the agents' status. */
function desktops(status: () => LocalRuntimeTunnelStatus, instances?: Instances) {
  if (macScreen) return macScreenDeps(macScreen, status, macScreenHost, instances)
  if (!desktopPool) return {}

  return poolDesktops(desktopPool, desktopWrapper, status, poolPeers, instances)
}

/** One line per agent whenever what the user would see changes. */
function report(): void {
  if (stopping) return
  const summary = formatRuntimeSummary(controller.state().agents)

  if (summary === lastSummary) return
  lastSummary = summary
  console.log(`${new Date().toLocaleTimeString()} ${device.label}\n${summary}`)
}

function stop(message = 'Stopping the local runtimes…'): void {
  if (stopping) process.exit(130)
  stopping = true
  memoryGuard.stop()
  console.log(message)
  void controller.shutdown().then(() => process.exit(0))
}

// With a session the agents follow it (signed out or switched user: stop); a Box stops on revocation.
if (!deviceCredential)
  setInterval(() => {
    const fresh = currentToken()

    if (!stopping && fresh !== signedIn) stop('Signed out of Nuphos; stopping the local runtimes.')
  }, 2_000)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop())
console.log(`Running this computer's agents for Nuphos as "${device.label}". Press Ctrl-C to stop.`)
console.log(
  'Agents you move onto this computer can be continued by anyone in that team, and their messages run commands here.',
)
await controller.setUser(owner)
let refreshing = false

setInterval(() => {
  if (stopping || refreshing) return
  const { providers, instanceIds } = watchRefreshTargets(controller.state(), process.env)

  if (!providers.length && !instanceIds.length) return
  refreshing = true
  void controller.refresh(false, providers, false, instanceIds).finally(() => {
    refreshing = false
  })
}, 30_000)
await signInClaude(controller, dataDir, owner, prepareAgentHome)
