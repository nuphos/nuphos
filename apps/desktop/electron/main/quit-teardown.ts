import type { App } from 'electron'

let tearDown: () => Promise<unknown> = () => Promise.resolve()

/** The registered teardown, run at most once: what a restart into an update runs before it
 * launches the new copy, which must not find the old one still stopping its runtime. */
export const tearDownNow = () => tearDown()

/**
 * Runs `teardown` once a quit is certain, holding the exit until it settles.
 * Only will-quit is certain: after before-quit a window can still cancel the
 * quit, and the app then lives on with whatever the teardown stopped (its
 * runtime, and with it the computer's presence).
 */
export function teardownOnQuit(
  app: Pick<App, 'on' | 'quit'>,
  teardown: () => Promise<unknown>,
): void {
  let started: Promise<unknown> | undefined
  let done = false

  tearDown = () => {
    started ??= teardown().finally(() => {
      done = true
    })

    return started
  }

  app.on('will-quit', (event) => {
    if (done) return
    event.preventDefault()
    // Electron drops a quit asked for while will-quit is still being dispatched, and a
    // teardown with nothing to wait for settles before that dispatch ends: quit on the
    // next turn of the event loop, or the app lingers windowless and never exits (#4524).
    void tearDown().finally(() => setImmediate(() => app.quit()))
  })
}
