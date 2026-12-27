import type { LocalRuntimePresence } from './presence'
import type { LocalAgentProvider, LocalRuntimeStatus } from './protocol'

import {
  runtimeVersionAtLeast,
  stableRuntimeVersion,
} from '@/lib/claude-code-preview/runtime-release'

/** The first Nuphos that knows an agent added after the rest. An older host refuses it as an
 *  invalid instance, which says nothing about updating (#5082). */
const FIRST_HOST: Partial<Record<LocalAgentProvider, { desktop: string; cli: string }>> = {
  cursor: { desktop: '0.137.0', cli: '0.30.0' },
  codebuddy: { desktop: '0.147.0', cli: '0.33.1' },
  // After 0.158.0 / 0.37.3, the releases current when MiniMax Code was added.
  minimax: { desktop: '0.158.1', cli: '0.37.4' },
  // After 0.178.0 / 0.41.4, the releases current when GitHub Copilot was added.
  copilot: { desktop: '0.178.1', cli: '0.41.5' },
  // After 0.181.4 / 0.41.13, the releases current when Oh My Pi was added.
  omp: { desktop: '0.181.5', cli: '0.41.14' },
  // The first that signs in several accounts; an older one refuses every Antigravity create
  // ("shared OS sign-in"). The next release after 0.157.0 / 0.37.2 at the earliest.
  antigravity: { desktop: '0.157.1', cli: '0.37.3' },
}

/** The Nuphos Desktop a host reports running; a CLI host reports its own Nuphos as `app` too. */
export const desktopApp = (status: Pick<LocalRuntimeStatus, 'app' | 'cliVersion'> | undefined) =>
  status?.cliVersion ? undefined : status?.app

const below = (running: string | undefined, floor: string) =>
  stableRuntimeVersion(running) && !runtimeVersionAtLeast(running, floor)

/** Whether the host reports a version older than the first that knows `provider`; an unknown
 *  version (a dev build) is never too old. */
export function tooOldFor(
  presence: Pick<LocalRuntimePresence, 'client' | 'status'>,
  provider: LocalAgentProvider,
): boolean {
  const first = FIRST_HOST[provider]

  if (!first) return false
  const [app, version] = presence.client?.split('/') ?? []
  const desktop =
    desktopApp(presence.status)?.version ?? (app === 'nuphos-desktop' ? version : undefined)
  const cli = presence.status?.cliVersion ?? (app === 'nuphos-cli' ? version : undefined)

  return below(desktop, first.desktop) || below(cli, first.cli)
}
