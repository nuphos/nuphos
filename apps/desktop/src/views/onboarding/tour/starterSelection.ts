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

/** Claude Code, then Codex, then Grok Build on this computer; null sends the Bot to the Box. */
export function pickLocalStarter(
  runtimes: readonly RuntimeInstance[],
  deviceId: string,
): StarterRuntime | null {
  for (const provider of STARTER_LOCAL_PROVIDERS) {
    const match = runtimes.find((instance) => usableRuntime(instance, deviceId, provider))

    if (match) return { runtimeId: match.id, agentRuntime: provider }
  }

  return null
}

/**
 * The runtime on this computer the first Bot is meant for: Claude Code, then Codex, then Grok
 * Build, installed and not signed out, as this computer's own CLI check sees it. Null means
 * none, and only then does the Bot go to the Box.
 */
export function plannedLocalProvider(
  cli: (provider: LocalAgentProvider) => AgentCliStatus | null | undefined,
): LocalAgentProvider | null {
  return (
    STARTER_LOCAL_PROVIDERS.find((provider) => {
      const status = cli(provider)

      return status?.installed === true && status.loggedIn !== false
    }) ?? null
  )
}

/** This computer's device when the first Bot starts on one of its runtimes, else nothing. */
export function localStarterDevice(
  state: LocalRuntimeState | null | undefined,
): string | undefined {
  // Off in a development window on Nuphos Cloud, which never registers this computer there.
  const deviceId = state?.detectionDisabled ? undefined : state?.deviceId

  return deviceId && plannedLocalProvider((provider) => state?.agents[provider].cli)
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
  }: { waitMs?: number; pollMs?: number; cancelled?: () => boolean } = {},
): Promise<StarterRuntime> {
  const started = Date.now()

  for (;;) {
    const match = pickLocalStarter(await list().catch(() => []), deviceId)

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
