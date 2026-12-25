import { setTimeout as sleep } from 'node:timers/promises'

import type { App } from 'electron'

/** Set by the restart into an update (updater.ts): the copy that restart launches inherits it. */
export const UPDATE_RELAUNCH_ENV = 'NUPHOS_UPDATE_RELAUNCH'

/**
 * The single-instance lock. The copy an update relaunches is started while the old one is
 * still stopping its runtime and holding the lock, so it waits for the lock a few seconds
 * instead of taking the failure for a second copy and quitting, which leaves no copy
 * running (#7907). Any other launch gives up at once: each failed request hands the
 * launch's argv, and a deep link in it, to the copy that has the lock, so a wait would
 * repeat it. Only that one relaunch inherits the mark, which is cleared so its children
 * do not.
 */
export async function acquireInstanceLock(
  app: Pick<App, 'requestSingleInstanceLock'>,
  env: NodeJS.ProcessEnv = process.env,
  waitMs = 10_000,
  stepMs = 250,
): Promise<boolean> {
  const afterUpdate = env[UPDATE_RELAUNCH_ENV] === '1'
  let waited = 0

  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a fixed key
  delete env[UPDATE_RELAUNCH_ENV]
  while (!app.requestSingleInstanceLock()) {
    if (!afterUpdate || waited >= waitMs) return false
    await sleep(stepMs)
    waited += stepMs
  }

  return true
}
