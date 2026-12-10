import { BrowserWindow } from 'electron'

import { logLocalTool } from '../../agent/local-exec.ts'

import { EnvironmentWatch } from './environment-watch.ts'

const environments = new EnvironmentWatch({
  onChange(reports) {
    for (const win of BrowserWindow.getAllWindows())
      win.webContents.send('localRuntime:environments', reports)
  },
  log(error) {
    logLocalTool('local environment detection failed', { error: String(error) })
  },
})

/** Conversation folders on this computer, replaced per team. The first report
 *  starts the scan; a server shows up the next time it is still there. */
export const setLocalEnvironmentSessions = (teamId: unknown, sessions: unknown) => {
  environments.start()

  return environments.setSessions(teamId, sessions)
}

export const localEnvironments = () => environments.current()
