import { boards } from '@/models/boards'

import { teamChangeWatcher } from './team-change-watcher'

import type { Board } from '@/models/boards'

export const onBoardChange = teamChangeWatcher<Board, string>(
  () =>
    boards().watch(
      [
        { $match: { operationType: { $in: ['insert', 'update', 'replace'] } } },
        { $project: { 'fullDocument.teamId': 1, 'fullDocument._id': 1 } },
      ],
      { fullDocument: 'updateLookup' },
    ),
  'agent.board_changes',
  (event, publishToTeam) => {
    if (!('fullDocument' in event) || !event.fullDocument) return
    const { teamId, _id } = event.fullDocument

    publishToTeam(teamId)?.(_id.toHexString())
  },
)
