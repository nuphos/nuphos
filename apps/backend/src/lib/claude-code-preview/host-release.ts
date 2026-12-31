import { desktopApp } from '@/lib/agent/devices/local-runtime/first-host-version'

import type { LocalRuntimePresence } from '@/lib/agent/devices/local-runtime/presence'

export type HostApp = 'desktop' | 'cli'
export type HostRelease = { app: HostApp; version: string }

const APP: Record<string, HostApp> = { 'nuphos-desktop': 'desktop', 'nuphos-cli': 'cli' }

/** What a computer's host reports about itself, else the app it connected as
 *  (`nuphos-desktop/0.119.2`). */
export function runningHosts(
  presence: Pick<LocalRuntimePresence, 'client' | 'status'> | null,
): Partial<Record<HostApp, string>> {
  const [app = '', version] = presence?.client?.split('/') ?? []
  const desktop = desktopApp(presence?.status)?.version

  return {
    ...(app in APP ? { [APP[app] ?? 'cli']: version } : {}),
    ...(presence?.status?.cliVersion ? { cli: presence.status.cliVersion } : {}),
    ...(desktop ? { desktop } : {}),
  }
}

/** The Nuphos a computer reports running, or nothing when it names no version. */
export function hostRelease(
  presence: Pick<LocalRuntimePresence, 'client' | 'status'>,
): HostRelease | undefined {
  const { desktop, cli } = runningHosts(presence)

  if (desktop) return { app: 'desktop', version: desktop }

  return cli ? { app: 'cli', version: cli } : undefined
}
