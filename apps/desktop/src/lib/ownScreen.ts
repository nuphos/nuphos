import type { ThisComputer } from './agentName.ts'

/**
 * Whether a desktop is the screen this window is drawn on: display 0 of this machine.
 * Streaming it here would show Nuphos showing the stream, nested without end, and the
 * frames never settle. Only the device counts, not the account: the screen is the machine's.
 */
export function isOwnScreen(
  here: ThisComputer,
  desktop: { deviceId?: string; display: number },
): boolean {
  return Boolean(here && desktop.display === 0 && desktop.deviceId === here.deviceId)
}
