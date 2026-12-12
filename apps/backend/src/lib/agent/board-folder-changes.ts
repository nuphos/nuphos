import { boardFolders } from '@/models/board-folders'

import { teamChangeWatcher } from './team-change-watcher'

import type { BoardFolder } from '@/models/board-folders'

export const onBoardFolderChange = teamChangeWatcher<BoardFolder, string>(
  () =>
    boardFolders().watch(
      [
        {
          $match: {
            $or: [
              { operationType: { $in: ['insert', 'replace'] } },
              { 'updateDescription.updatedFields.updatedAt': { $exists: true } },
              { 'updateDescription.updatedFields.position': { $exists: true } },
            ],
          },
        },
        { $project: { 'fullDocument.teamId': 1, 'fullDocument._id': 1 } },
      ],
      { fullDocument: 'updateLookup' },
    ),
  'agent.board_folder_changes',
  (event, publishToTeam) => {
    if (!('fullDocument' in event) || !event.fullDocument) return
    const { teamId, _id } = event.fullDocument

    publishToTeam(teamId)?.(_id.toHexString())
  },
)
