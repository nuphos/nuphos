import { addableAgents, teammateBots } from './channelPeople'
import { useTeamDirectory } from './useTeamDirectory'

import type { Pickable } from './PersonFace'
import type { ChannelAgent } from '../../api/agent-types'

/** The Bots a chat can bring in: the viewer's own, and teammates' public ones (#5683). */
export function useJoinableBots(
  teamId: string,
  viewerId: string,
  agents: ChannelAgent[],
  enabled: boolean,
): Pickable[] {
  const directory = useTeamDirectory(teamId, enabled)

  return enabled
    ? [...addableAgents(teamId, viewerId, agents), ...teammateBots(directory, viewerId, agents)]
    : []
}
