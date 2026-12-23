import { app } from 'electron'

import { devCdpPort, refusedLaunchSwitch } from './debug-switches.ts'

// Set by vite.config.ts at build time, never read from the environment at run time, so only a
// package built for the e2e suite (NUPHOS_DEBUGGABLE_BUILD=1) accepts debugging switches.
// Undefined outside a Vite build (the unit tests), which counts as not debuggable.
declare const __NUPHOS_DEBUGGABLE_BUILD__: unknown

const debuggableBuild =
  typeof __NUPHOS_DEBUGGABLE_BUILD__ === 'boolean' && __NUPHOS_DEBUGGABLE_BUILD__
const kind = { packaged: app.isPackaged, debuggableBuild }
const refused = refusedLaunchSwitch((name) => app.commandLine.hasSwitch(name), kind)

if (refused) {
  console.error(`[launch] --${refused} is not accepted by a packaged build; quitting`)
  process.exit(1)
}

// Dev-only: a DevTools port for the e2e harness to attach to the renderer. `bun run dev`
// claims a free one per instance and records it in `bun run dev:instances`. It has to be set
// before app.whenReady(); appendSwitch is a no-op after ready.
const port = devCdpPort(process.env, kind)

if (port) app.commandLine.appendSwitch('remote-debugging-port', port)
