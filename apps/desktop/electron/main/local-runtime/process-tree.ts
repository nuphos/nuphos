import { execFile } from 'node:child_process'

import type { ChildProcess } from 'node:child_process'

/** How long to wait for taskkill, so one that hangs can't hang whoever waits on the tree. */
export const TASKKILL_TIMEOUT_MS = 10_000

/**
 * Windows has no signals or process groups: `kill()` ends one process and leaves the
 * processes it started running. `taskkill /T` ends the whole tree, and has once it exits.
 */
export function taskkillTree(pid: number): Promise<void> {
  const taskkill = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\taskkill.exe`

  return new Promise((resolve) => {
    // No taskkill, or one that hangs and is killed: nothing else can end the tree.
    execFile(taskkill, ['/pid', String(pid), '/T', '/F'], { timeout: TASKKILL_TIMEOUT_MS }, () => {
      resolve()
    })
  })
}

/**
 * Stops a process and what it started: SIGTERM lets it reap its children. On Windows
 * SIGTERM ended openab alone; its agents kept running in the workspace and removing
 * the agent failed with EBUSY (#6707). Resolves once the tree is ended: on Windows when
 * taskkill exits, which can be after the process itself has.
 */
export function terminateTree(child: ChildProcess): Promise<void> {
  if (process.platform === 'win32' && child.pid != null) return taskkillTree(child.pid)
  child.kill('SIGTERM')

  return Promise.resolve()
}
