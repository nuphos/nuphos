import { readAutoInstall, writeAutoInstall } from './auto-update-electron'
import { checkForUpdates, getUpdaterState, installUpdate } from './updater'

/** The app's own updates: status, a check, the restart, and installing by itself when idle. */
export const updaterChannels = {
  'updater:getState': () => getUpdaterState(),
  // `manual`: a click on Check for updates, which a self-hosted backend's app waits for.
  'updater:check': (_e: unknown, manual: unknown) => checkForUpdates(manual === true),
  'updater:install': () => installUpdate(),
  'updater:getAutoInstall': () => readAutoInstall(),
  'updater:setAutoInstall': (_e: unknown, value: unknown) => writeAutoInstall(value),
}
