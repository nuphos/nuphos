// A computer that runs the `nuphos` CLI (a server, or a computer from Nuphos) keeps its Nuphos
// current itself, the way the Desktop does (auto-update.ts): when a newer CLI is out, on unless
// whoever manages the computer turned it off, at a check that finds no task running. Unlike the
// Desktop it does not wait for idle minutes: a computer several agents use is free between turns
// but never for long (#4210).
// `nuphos update` installs the release and restarts the service the host runs under, also when
// whoever manages the computer asks for it from its card.
//
// Runtime imports stay free of Electron so this loads under plain `node --test`.

import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { DEFAULT_AUTO_INSTALL, parseAutoInstall, shouldAutoInstall } from '../auto-update.ts'

import { RuntimeTaskActivity } from './sleep-prevention.ts'

import type { AppUpdateStatus } from './app-update-request.ts'
import type { AutoInstallPreferences } from '../auto-update.ts'

export const CLI_UPDATE_CHECK_MS = 15 * 60_000

/** Where the switch and the last release it went for are kept: the agent home. */
export function autoInstallFiles(home: string) {
  return {
    preferences: path.join(home, 'auto-update.json'),
    tried: path.join(home, 'auto-update-tried'),
  }
}

export function readCliAutoInstall(home: string): AutoInstallPreferences {
  try {
    return parseAutoInstall(JSON.parse(readFileSync(autoInstallFiles(home).preferences, 'utf8')))
  } catch {
    return { ...DEFAULT_AUTO_INSTALL }
  }
}

/** Whether `candidate` is a newer `major.minor.patch` than `current`. */
export function newerRelease(candidate: string, current: string): boolean {
  const release = /^\d+\.\d+\.\d+$/u

  if (!release.test(candidate) || !release.test(current)) return false
  // As one number: each part below 100 000, which a release never reaches.
  const value = (v: string) => v.split('.').reduce((sum, part) => sum * 100_000 + Number(part), 0)

  return value(candidate) > value(current)
}

export type CliAutoUpdateDeps = {
  /** The CLI this host runs (`NUPHOS_CLI_VERSION`). */
  version: string
  home: string
  latest: () => Promise<string | null>
  /** A task runs here now, the agents asked (RuntimeTaskActivity.refresh). */
  busy: () => Promise<boolean>
  /** Starts `nuphos update`; false when it could not start. */
  update: () => Promise<boolean>
}

/** One check: starts `nuphos update` and returns the release when it is time to. */
export async function checkCliUpdate(deps: CliAutoUpdateDeps): Promise<string | null> {
  const latest = await deps.latest().catch(() => null)

  if (!latest) return null
  const { tried } = autoInstallFiles(deps.home)
  // An update to this release ran and the host came back on the old one: retrying alone could loop.
  const failedBefore = readTried(tried) === latest
  const due = shouldAutoInstall(
    {
      enabled: readCliAutoInstall(deps.home).enabled,
      ready: newerRelease(latest, deps.version),
      failedBefore,
      busy: await deps.busy(),
      idleSeconds: 0,
    },
    // Between turns is enough: no idle wait.
    0,
  )

  // Noted once it started, so a release whose update could not even start is tried again.
  if (!due || !(await deps.update())) return null
  writeFileSync(tried, latest)

  return latest
}

/** A check on the timer: whatever goes wrong is logged, never thrown at the host. */
export function tickCliUpdate(deps: CliAutoUpdateDeps): Promise<string | null> {
  return checkCliUpdate(deps).catch((error: unknown) => {
    console.error(`Could not check for a Nuphos update: ${String(error)}`)

    return null
  })
}

function readTried(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

/** The newest CLI release, as `nuphos update` asks for it. */
export async function latestCliRelease(apiUrl: string): Promise<string | null> {
  const response = await fetch(new URL('/cli/latest', apiUrl), {
    signal: AbortSignal.timeout(5_000),
  })

  return response.ok ? (await response.text()).trim() || null : null
}

/** `nuphos update`, apart from this host: the restart it ends with stops the host. */
export function runCliUpdate(exe: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(exe, ['update'], { detached: true, stdio: 'ignore' })

    child.once('error', () => {
      resolve(false)
    })
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}

/** `NUPHOS_AUTO_UPDATE_CHECK_SECONDS` checks sooner for testing; never more often than 5 s. */
export function checkInterval(env: NodeJS.ProcessEnv): number {
  const seconds = Number(env.NUPHOS_AUTO_UPDATE_CHECK_SECONDS)

  return Number.isFinite(seconds) && seconds > 0
    ? Math.max(5, Math.floor(seconds)) * 1_000
    : CLI_UPDATE_CHECK_MS
}

export function startCliAutoUpdate(
  deps: CliAutoUpdateDeps,
  every = CLI_UPDATE_CHECK_MS,
): () => void {
  const timer = setInterval(() => void tickCliUpdate(deps), every)

  timer.unref()

  return () => {
    clearInterval(timer)
  }
}

/** Gives the backend's `update` request to `update`, and every other request to `handle`. */
export function withAppUpdate(
  handle: ((request: unknown) => Promise<unknown>) | undefined,
  update: {
    ready: () => { failedBefore: boolean } | null
    install: () => void
    /** Lets the answer reach the backend before the app quits. */
    defer?: (run: () => void) => void
  },
): (request: unknown) => Promise<unknown> {
  return (request) => {
    if ((request as { method?: unknown } | null)?.method !== 'update')
      return handle?.(request) ?? Promise.reject(new Error('Instance management unavailable'))
    const ready = update.ready()

    if (!ready) return Promise.reject(new Error('No update is downloaded on this computer yet.'))
    if (ready.failedBefore)
      return Promise.reject(
        new Error('The last update did not install on this computer. Install it there.'),
      )
    const defer = update.defer ?? ((run) => setTimeout(run, 1_000))

    defer(update.install)

    return Promise.resolve({})
  }
}

/**
 * The switch, changed from the computer's card (`method: 'autoInstall'`); every other request goes
 * to `handle`. `write` keeps it where this computer reads it.
 */
export function withAutoInstallRequest(
  handle: ((request: unknown) => Promise<unknown>) | undefined,
  write: (value: unknown) => AutoInstallPreferences,
  /** The status changed: the card shows the switch as it now is. */
  changed?: () => void,
): (request: unknown) => Promise<unknown> {
  return (request) => {
    const { method, enabled } = (request ?? {}) as { method?: unknown; enabled?: unknown }

    if (method !== 'autoInstall')
      return handle?.(request) ?? Promise.reject(new Error('Instance management unavailable'))

    try {
      const next = write({ enabled })

      changed?.()

      return Promise.resolve(next)
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }
}

export function writeCliAutoInstall(home: string, value: unknown): AutoInstallPreferences {
  const next = parseAutoInstall(value)

  writeFileSync(autoInstallFiles(home).preferences, JSON.stringify(next))

  return next
}

/**
 * What the CLI host adds for it: the task activity its tunnel reports to, and the status and
 * requests the computer's card reads and acts through: the switch, and Update, which installs
 * the newest release the last check read at once (`method: 'update'`), as the Desktop restarts
 * into its own (app-update-request.ts). Checks start at once.
 */
export function cliAutoUpdate(
  apiUrl: () => string,
  changed: () => void,
  env = process.env,
  run = { latest: () => latestCliRelease(apiUrl()), update: runCliUpdate },
) {
  const home = env.NUPHOS_AGENT_HOME
  const version = env.NUPHOS_CLI_VERSION
  // Set only when the host runs as the service, whose restart brings the update up (agent.rs).
  const exe = env.NUPHOS_CLI_EXE
  const self = home && version && exe ? { home, version, exe } : undefined
  const activity = new RuntimeTaskActivity()
  let latest: string | null = null
  const read = async () => {
    const found = await run.latest()

    if (found !== latest) {
      latest = found
      changed()
    }

    return found
  }
  /** The newer release Update would install, if any. */
  const staged = () => (self && latest && newerRelease(latest, self.version) ? latest : null)

  if (self) {
    void read().catch(() => null)
    startCliAutoUpdate(
      {
        version: self.version,
        home: self.home,
        latest: read,
        busy: () => activity.refresh(),
        update: () => run.update(self.exe),
      },
      checkInterval(env),
    )
  }

  return {
    activity,
    // Only a host that updates itself shows the switch and takes Update: a foreground one never
    // would (#4792).
    wrap: <S extends object>(
      status: () => S,
      instances?: (request: unknown) => Promise<unknown>,
    ): [() => S & { autoInstall?: boolean; app?: AppUpdateStatus }, typeof instances] => {
      if (!self) return [status, instances]
      const { tried } = autoInstallFiles(self.home)

      return [
        () => {
          const release = staged()

          return {
            ...status(),
            autoInstall: readCliAutoInstall(self.home).enabled,
            app: {
              version: self.version,
              ...(release && { update: { version: release, ready: true } }),
            },
          }
        },
        withAutoInstallRequest(
          withAppUpdate(instances, {
            ready: () => {
              const release = staged()

              return release ? { failedBefore: readTried(tried) === release } : null
            },
            install: () => {
              const release = staged()

              // Noted as the timer notes its own, so a release that comes back old is not retried.
              void run.update(self.exe).then((started) => {
                if (started && release) writeFileSync(tried, release)
              })
            },
          }),
          (value) => writeCliAutoInstall(self.home, value),
          changed,
        ),
      ]
    },
  }
}
