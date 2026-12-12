import type { AgentCliStatus, LocalRuntimeState } from '../../../api/device-types.ts'
import type { LocalAgentProvider } from '../../../api/local-agent-providers.ts'
import type { RuntimeInstance } from '../../../types/runtime.ts'

/** Runtimes on this computer the first Bot may start on, best first. */
export const STARTER_LOCAL_PROVIDERS: readonly LocalAgentProvider[] = [
  'claude-code',
  'codex',
  'grok',
]

/** Where the first Bot runs; the screen never says which. */
export type StarterRuntime = { runtimeId: string; agentRuntime: string }

/** A runtime on `deviceId` that can take a Bot right now: online, signed in, working. */
export function usableRuntime(
  instance: RuntimeInstance,
  deviceId: string,
  provider: string,
): boolean {
  return (
    instance.local?.deviceId === deviceId &&
    instance.local.online !== false &&
    instance.local.signedIn !== false &&
    !instance.local.probeError &&
    instance.provider === provider &&
    instance.status === 'active' &&
    !instance.notReady &&
    !instance.deletion
  )
}

/**
 * Claude Code, then Codex, then Grok Build on this computer; null sends the Bot to the Box. With
 * `only`, just that runtime counts, so a pick is never swapped for another one.
 */
export function pickLocalStarter(
  runtimes: readonly RuntimeInstance[],
  deviceId: string,
  only?: LocalAgentProvider,
): StarterRuntime | null {
  for (const provider of only ? [only] : STARTER_LOCAL_PROVIDERS) {
    const match = runtimes.find((instance) => usableRuntime(instance, deviceId, provider))

    if (match) return { runtimeId: match.id, agentRuntime: provider }
  }

  return null
}

/** What the first Bot can run on: a runtime on this computer, or OpenCode on the free computer. */
export type StarterChoice = LocalAgentProvider | 'opencode'

/** Installed and not signed out, as this computer's own CLI check sees it. */
const usableCli = (status: AgentCliStatus | null | undefined) =>
  status?.installed === true && status.loggedIn !== false

/**
 * The runtimes on this computer the first Bot may start on, best first: Claude Code, then Codex,
 * then Grok Build, installed and not signed out. Empty means none.
 */
export function localStarterProviders(
  cli: (provider: LocalAgentProvider) => AgentCliStatus | null | undefined,
): LocalAgentProvider[] {
  return STARTER_LOCAL_PROVIDERS.filter((provider) => usableCli(cli(provider)))
}

/** The best of those; null sends the Bot to the Box. */
export function plannedLocalProvider(
  cli: (provider: LocalAgentProvider) => AgentCliStatus | null | undefined,
): LocalAgentProvider | null {
  return localStarterProviders(cli).at(0) ?? null
}

/**
 * Everything the first Bot can be started on, in the order shown: this computer's runtimes, then
 * OpenCode on the free computer when there is one. With a Box it is never empty.
 */
export function starterChoices(
  state: LocalRuntimeState | null | undefined,
  boxAvailable: boolean,
): StarterChoice[] {
  // Off in a development window on Nuphos Cloud, which never registers this computer there.
  const here = state?.detectionDisabled
    ? []
    : localStarterProviders((provider) => state?.agents[provider]?.cli)

  return boxAvailable ? [...here, 'opencode'] : here
}

/**
 * This computer's device when the first Bot starts on one of its runtimes (`choice`, else the
 * best one), else nothing.
 */
export function localStarterDevice(
  state: LocalRuntimeState | null | undefined,
  choice?: StarterChoice,
): string | undefined {
  if (choice === 'opencode') return undefined
  // Off in a development window on Nuphos Cloud, which never registers this computer there.
  const deviceId = state?.detectionDisabled ? undefined : state?.deviceId
  const providers = localStarterProviders((provider) => state?.agents[provider]?.cli)

  return deviceId && (choice ? providers.includes(choice) : providers.length > 0)
    ? deviceId
    : undefined
}

/** The planned runtime is not usable here yet after the wait; Retry looks again. */
export class LocalStarterUnavailable extends Error {}

/**
 * Polls until a starter runtime on `deviceId` is usable, such as once a reconnecting computer
 * is back, for up to `waitMs`. Throws LocalStarterUnavailable after that rather than moving the
 * Bot somewhere the tour never showed.
 */
export async function waitForLocalStarter(
  list: () => Promise<readonly RuntimeInstance[]>,
  deviceId: string,
  {
    waitMs = 10_000,
    pollMs = 2_000,
    cancelled = () => false,
    only,
  }: {
    waitMs?: number
    pollMs?: number
    cancelled?: () => boolean
    only?: LocalAgentProvider
  } = {},
): Promise<StarterRuntime> {
  const started = Date.now()

  for (;;) {
    const match = pickLocalStarter(await list().catch(() => []), deviceId, only)

    if (match) return match
    if (cancelled()) throw new DOMException('Cancelled', 'AbortError')
    if (Date.now() - started + pollMs > waitMs) throw new LocalStarterUnavailable()
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

/** Rejects once `ms` pass; the call itself goes on, so retrying must be safe. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), ms)
  })

  return Promise.race([promise, expired]).finally(() => clearTimeout(timer))
}
