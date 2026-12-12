import { spawn } from 'node:child_process'

import type { ChildProcess } from 'node:child_process'

/**
 * Windows has no signals or process groups: `kill()` ends one process and leaves the
 * processes it started running. `taskkill /T` ends the whole tree.
 */
export function taskkillTree(pid: number) {
  const taskkill = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\taskkill.exe`

  spawn(taskkill, ['/pid', String(pid), '/T', '/F']).on('error', () => {
    // No taskkill: nothing else can end the tree.
  })
}

/**
 * Stops a process and what it started: SIGTERM lets it reap its children. On Windows
 * SIGTERM ended openab alone; its agents kept running in the workspace and removing
 * the agent failed with EBUSY (#6707).
 */
export function terminateTree(child: ChildProcess) {
  if (process.platform === 'win32' && child.pid != null) taskkillTree(child.pid)
  else child.kill('SIGTERM')
}
