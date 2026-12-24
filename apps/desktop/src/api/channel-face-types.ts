import type { AgentProvider } from '../types/runtime.ts'

/** A member a chat's icon shows (up to two, whoever spoke last first): a person, or an agent by its session. */
export type ChannelFace = {
  id: string
  name: string
  avatarURL?: string
  agent?: { avatar?: string; avatarBackground?: string; provider?: AgentProvider }
}

/**
 * The turn an agent runs for the chat it is listed in, as every member of that chat may see
 * it: that it works there and its own words for the step. Absent while it answers elsewhere.
 */
export type AtWork = { runtimeState?: import('../lib/runtimeExecution').RuntimeExecution }
