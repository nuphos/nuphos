import { boardCreatorInTeam } from '@/lib/boards/holder'
import { canReadBoard } from '@/lib/boards/visibility'
import { errorMessage, logEvent } from '@/lib/observability'
import { boards } from '@/models/boards'

import { teamChangeWatcher } from './team-change-watcher'

import type { BoardViewer } from '@/lib/boards/visibility'
import type { Board } from '@/models/boards'

/** A board that changed, and which of the team's members may hear of it. */
export type BoardChange = { boardId: string; readableBy: (viewer: BoardViewer) => boolean }

const SHARING = new Set(['visibility', 'members', 'createdBy'])

export const onBoardChange = teamChangeWatcher<Board, BoardChange>(
  () =>
    boards().watch(
      [
        { $match: { operationType: { $in: ['insert', 'update', 'replace'] } } },
        {
          $project: {
            operationType: 1,
            'updateDescription.updatedFields.visibility': 1,
            'updateDescription.updatedFields.members': 1,
            'updateDescription.updatedFields.createdBy': 1,
            'updateDescription.removedFields': 1,
            'fullDocument.teamId': 1,
            'fullDocument._id': 1,
            'fullDocument.createdBy': 1,
            'fullDocument.visibility': 1,
            'fullDocument.members': 1,
          },
        },
      ],
      { fullDocument: 'updateLookup' },
    ),
  'agent.board_changes',
  (event, publishToTeam) => {
    if (!('fullDocument' in event) || !event.fullDocument) return
    const { teamId, _id, ...access } = event.fullDocument
    const description = event.operationType === 'update' ? event.updateDescription : undefined
    const changed = [
      ...Object.keys(description?.updatedFields ?? {}),
      ...(description?.removedFields ?? []),
    ]
    // A member who just lost a board has to hear of it to drop it, and the change only
    // carries who reads it now. So a change of sharing goes to the team: it names an id,
    // and reading the board is still checked.
    const reshared = changed.some((field) => SHARING.has(field))
    const publish = publishToTeam(teamId)

    if (!publish) return
    // Administrators read a board whose creator left, so the stream looks that up too.
    void boardCreatorInTeam(teamId, access)
      .then((inTeam) => {
        publish({
          boardId: _id.toHexString(),
          readableBy: (viewer) => reshared || canReadBoard(access, viewer, inTeam),
        })
      })
      .catch((error: unknown) => {
        logEvent('warn', 'agent.board_changes.member_lookup_failed', {
          error: errorMessage(error),
        })
      })
  },
)
