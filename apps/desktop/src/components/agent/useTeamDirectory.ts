import { useQuery } from '@tanstack/react-query'

import { teamDirectoryQuery } from '../../lib/query/team'

import type { TeamDirectoryMember } from '../../api/bot-directory-types'

/** The team's people with their public Bots and the viewer's own; undefined until read (#5683). */
export function useTeamDirectory(
  teamId: string,
  enabled = true,
  refetchOnMount?: 'always',
): TeamDirectoryMember[] | undefined {
  return useQuery({ ...teamDirectoryQuery(teamId), enabled, refetchOnMount }).data
}
