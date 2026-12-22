import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import type { App } from 'electron'

/**
 * The single-instance lock. The copy an update relaunches is started while the old one is
 * still stopping its runtime and holding the lock, so it waits for the lock a few seconds
 * instead of taking the failure for a second copy and quitting, which leaves no copy
 * running (#7907). Any other launch gives up at once: the copy that has the lock gets it
 * as `second-instance`, and a wait would repeat that, and the deep link it carries.
 */
export async function acquireInstanceLock(
  app: Pick<App, 'requestSingleInstanceLock'>,
  userDataDir: string,
  waitMs = 10_000,
  stepMs = 250,
): Promise<boolean> {
  // The restart into an update leaves update-restart.json behind (updater.ts).
  const afterUpdate = existsSync(join(userDataDir, 'update-restart.json'))
  let waited = 0

  while (!app.requestSingleInstanceLock()) {
    if (!afterUpdate || waited >= waitMs) return false
    await sleep(stepMs)
    waited += stepMs
  }

  return true
}
