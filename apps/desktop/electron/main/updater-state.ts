export type UpdaterState =
  | { kind: 'idle' }
  /** A self-hosted backend: the app checks for updates only when asked. */
  | { kind: 'manual' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  /** This copy cannot update itself: an unpacked build, or not an AppImage on Linux. */
  | { kind: 'unavailable' }
  | {
      kind: 'downloading'
      version: string
      transferred: number
      total: number
      bytesPerSecond: number
    }
  /** installerUrl: set when the last restart came back without this version. */
  | { kind: 'ready'; version: string; installerUrl: string | null }
  | { kind: 'error' }
