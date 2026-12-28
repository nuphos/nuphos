// What a chat's members may see of a turn an agent runs for that chat: that it is at work
// there, and none of its words. A turn steered in from a private chat lists this one too, so
// whatever the agent wrote for its step may be about work this chat's members cannot read.
import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'

export type ChannelAgentWork = {
  state: 'active'
  schemaVersion: 2
  phase: 'working'
  channelIds: string[]
}

/**
 * That the agent is at work in this chat, or nothing when no turn answers it. Nothing is
 * copied from the turn's state: its label, its tools, its open requests, its desktops and the
 * other chats it answers stay with the agent's owner. A turn held on a question or an
 * approval shows no line: its card in the chat is what answers it.
 */
export function channelAgentWork(
  channelId: string,
  stored: SessionExecutionState | null | undefined,
  run: { channelIds: string[] } | null | undefined,
): ChannelAgentWork | undefined {
  if (!run?.channelIds.includes(channelId)) return undefined
  // With no push yet, the run itself says a turn is on.
  if (stored && (stored.state !== 'active' || stored.requests?.length)) return undefined

  return { state: 'active', schemaVersion: 2, phase: 'working', channelIds: [channelId] }
}
