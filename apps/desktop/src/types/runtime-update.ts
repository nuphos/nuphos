import type { AgentProvider } from './runtime.ts'

export type RuntimeUpdateStatus = {
  state: 'unknown' | 'current' | 'available' | 'waiting' | 'updating' | 'failed'
  currentVersion?: string
  latestVersion?: string
  targetVersion?: string
  releaseUrl: string
  error?: string
  /** The agent CLIs a computer runs. Absent from older backends. */
  agents?: AgentCliUpdate[]
  /** What one update can name: 'runtime', or a CLI by its provider. Absent from older backends. */
  targets?: string[]
}

/** One agent CLI on a computer, installed and latest. */
export type AgentCliUpdate = {
  provider: AgentProvider
  currentVersion?: string
  latestVersion?: string
  /** Its own update is installing it. */
  updating?: boolean
  /** Why its last own update failed, until the next one. */
  error?: string
}
