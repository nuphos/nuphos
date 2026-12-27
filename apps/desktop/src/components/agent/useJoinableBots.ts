import { addableAgents, teammateBots } from './channelPeople'
import { useTeamDirectory } from './useTeamDirectory'

import type { Pickable } from './PersonFace'
import type { ChannelAgent } from '../../api/agent-types'

/** The Bots a chat can bring in: the viewer's own and teammates' public ones (#5683), and the latter alone. */
export function useJoinableBots(
  teamId: string,
  viewerId: string,
  agents: ChannelAgent[],
  enabled: boolean,
): { all: Pickable[]; teammates: Pickable[] } {
  const directory = useTeamDirectory(teamId, enabled)

  if (!enabled) return { all: [], teammates: [] }
  const teammates = teammateBots(directory, viewerId, agents)

  return { all: [...addableAgents(teamId, viewerId, agents), ...teammates], teammates }
}
