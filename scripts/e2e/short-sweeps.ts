// With E2E_SWEEP_MS set, the two minute sweep timers below wait that long instead. Each is logged,
// and stack.ts fails a backend that missed one, where a "kept" check would pass with no sweep run.
import { readFileSync } from 'node:fs'

const ms = Number(process.env.E2E_SWEEP_MS)

const SHORTENED_SWEEPS = [
  ['setInterval', 'box-free-sweep'],
  ['setTimeout', 'conversation-auto-archive'],
] as const

/** Follows the backends started with E2E_SWEEP_MS, all logging to `logFile`. */
export function shortSweeps(logFile: string) {
  let starts = 0

  return {
    /** Counts a backend about to start with `env`, which is returned. */
    started(name: string, env: Record<string, string>) {
      if (env.E2E_SWEEP_MS && name === 'backend') starts += 1

      return env
    },
    /** Whether each of them has shortened both timers. */
    shortened(): Promise<boolean> {
      const log = starts ? readFileSync(logFile, 'utf8') : ''

      return Promise.resolve(
        SHORTENED_SWEEPS.every(
          ([, file]) => log.split(`e2e.short_sweep ${file}\n`).length > starts,
        ),
      )
    },
  }
}

if (ms) {
  for (const [name, file] of SHORTENED_SWEEPS) {
    const real = globalThis[name] as (...args: unknown[]) => unknown

    globalThis[name] = ((handler: unknown, delay?: number, ...args: unknown[]) => {
      // The frame after this one: the caller itself, not whoever called it.
      const caller = new Error('caller').stack?.split('\n')[2]
      const short = delay === 60_000 && caller?.includes(file)

      if (short) console.log(`e2e.short_sweep ${file}`)

      return real(handler, short ? ms : delay, ...args)
    }) as never
  }
}
