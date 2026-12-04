/**
 * Whether a desktop is the screen this window is drawn on: display 0 of this machine, whether
 * this app or the CLI (`nuphos agent`) on it hands it over. Streaming it here would show Nuphos
 * showing the stream, nested without end, and the frames never settle. Only the machine counts,
 * not the account: the screen is the machine's.
 */
export function isOwnScreen(
  machine: readonly string[] | undefined,
  desktop: { deviceId?: string; display: number },
): boolean {
  return desktop.display === 0 && Boolean(desktop.deviceId && machine?.includes(desktop.deviceId))
}
