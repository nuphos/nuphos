// What a chat's members may see of a turn an agent runs for that chat: that it is at work
// there and the words it put on its step. Whoever reads the chat reads this, whoever's agent
// it is, so nothing the owner alone may see rides along.
import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'

type Tool = NonNullable<SessionExecutionState['tools']>[number] & { description?: unknown }

export type ChannelAgentWork = Pick<
  SessionExecutionState,
  'state' | 'schemaVersion' | 'phase' | 'label' | 'epoch' | 'revision'
> & {
  tools?: { id: string; status?: string; description: string }[]
  channelIds: string[]
}

// A line of the chat, not a transcript.
const MAX_WORDS = 200
const RUNNING = new Set(['running', 'in_progress', 'pending'])

const described = (tool: Tool): tool is Tool & { description: string } =>
  RUNNING.has(tool.status ?? '') && typeof tool.description === 'string' && tool.description !== ''

/**
 * The turn as the chat's line shows it, or nothing when no turn answers this chat. A tool's
 * title, command, input and output, the turn's open requests, its desktops and the other
 * chats it answers stay with the agent's owner. A turn held on a question or an approval
 * shows no line: its card in the chat is what answers it.
 */
export function channelAgentWork(
  channelId: string,
  stored: SessionExecutionState | null | undefined,
  run: { channelIds: string[] } | null | undefined,
): ChannelAgentWork | undefined {
  if (!run?.channelIds.includes(channelId)) return undefined
  // No push yet: the run itself says a turn is on.
  if (!stored)
    return { state: 'active', schemaVersion: 2, phase: 'working', channelIds: [channelId] }
  if (stored.state !== 'active' || stored.requests?.length) return undefined
  const tools = ((stored.tools ?? []) as Tool[]).filter(described).map((tool) => ({
    id: tool.id,
    ...(tool.status ? { status: tool.status } : {}),
    description: tool.description.slice(0, MAX_WORDS),
  }))

  return {
    state: 'active',
    ...(stored.schemaVersion === undefined ? {} : { schemaVersion: stored.schemaVersion }),
    ...(stored.phase ? { phase: stored.phase } : {}),
    // A plan entry is the agent's own words for its step; any other label is not shown.
    ...(stored.phase === 'plan' && stored.label ? { label: stored.label.slice(0, MAX_WORDS) } : {}),
    ...(stored.epoch ? { epoch: stored.epoch } : {}),
    ...(stored.revision === undefined ? {} : { revision: stored.revision }),
    ...(tools.length ? { tools } : {}),
    channelIds: [channelId],
  }
}
