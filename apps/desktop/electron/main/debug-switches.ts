// Switches that open the app to a debugger or turn off the renderer's isolation. A packaged
// build is meant to run as shipped, so it starts with none of them: `launch-guard.ts` quits
// before any window or session exists when one is on its command line.
export const DEBUG_SWITCHES = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'remote-debugging-address',
  'remote-allow-origins',
  'inspect',
  'inspect-brk',
  'inspect-port',
  'inspect-publish-uid',
  'debug',
  'debug-brk',
  'debug-port',
  'js-flags',
  'disable-web-security',
] as const

export type LaunchKind = {
  /** `app.isPackaged`: false only under `bun run dev` and the e2e suite's unpacked app. */
  packaged: boolean
  /** A package built for the e2e suite, which drives it over DevTools (`NUPHOS_DEBUGGABLE_BUILD`). */
  debuggableBuild: boolean
}

/** The first debugging switch this launch may not carry, or undefined when it may start.
 *  `hasSwitch` is `app.commandLine.hasSwitch`, which reads the command line as Chromium does. */
export function refusedLaunchSwitch(
  hasSwitch: (name: string) => boolean,
  { packaged, debuggableBuild }: LaunchKind,
): string | undefined {
  if (!packaged || debuggableBuild) return undefined

  return DEBUG_SWITCHES.find((name) => hasSwitch(name))
}

/** The DevTools port `bun run dev` and the e2e suite ask for with ATLAS_DEV_CDP_PORT. Only an
 *  unpacked app opens one; a packaged build ignores the variable. */
export function devCdpPort(
  env: Record<string, string | undefined>,
  { packaged }: Pick<LaunchKind, 'packaged'>,
): string | undefined {
  if (packaged) return undefined
  const port = env.ATLAS_DEV_CDP_PORT?.trim()

  return port && /^\d{1,5}$/.test(port) ? port : undefined
}
