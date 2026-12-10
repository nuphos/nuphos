import { useEffect, useState } from 'react'

import { useStableCallback } from '../hooks/useStableCallback'
import { useTeamMemberList } from '../hooks/useTeamMemberList'

import {
  forgetLastTeamBoard,
  keepLastTeamBoard,
  rememberTeamBoard,
  useLastTeamBoard,
} from './sidebar/teamBoardView'
import { teamBoardLanding } from './teamBoardLanding'
import { TeamBoardsList } from './TeamBoardsList'
import { TeamBoardView } from './TeamBoardView'
import { useTeamBoards } from './useTeamBoards'

/**
 * The team's Boards over the official API (#5413): the list, or one board when the page's
 * filter names it (/teams/T/boards/<id>).
 *
 * Reached with no board named, it opens the one the team last had open; "All Boards" still
 * shows the list for the rest of that visit.
 */
export function TeamBoardsPage({
  teamId,
  currentUserId,
  boardId,
  onOpenBoard,
  onOpenConversation,
}: {
  teamId: string
  currentUserId: string
  boardId: string
  /** '' goes back to the list. */
  onOpenBoard: (boardId: string) => void
  onOpenConversation: (sessionId: string) => void
}) {
  const role = useTeamMemberList(teamId)?.find((member) => member.id === currentUserId)?.role
  const canEdit = role === 'ADMINISTRATOR' || role === 'EDITOR'
  const remembered = useLastTeamBoard(teamId)
  // The sidebar holds this list open, so arriving reads nothing new.
  const boards = useTeamBoards(teamId)
  const listed = boards.isSuccess ? boards.data : null
  // "All Boards" is this visit asking for the list; landing again would take them off it.
  const [atList, setAtList] = useState(false)
  const landing = teamBoardLanding({
    boardId,
    remembered,
    ids: listed?.map((board) => board.id) ?? null,
    atList,
  })
  const opening = landing && 'open' in landing ? landing.open : null
  const stale = landing !== null && 'forget' in landing
  // The board the page opened by itself: the only one that may leave without a word.
  const [landed, setLanded] = useState<string | null>(null)

  if (opening && landed !== opening) setLanded(opening)

  // The sidebar list marks the board on show, however it came to be: a click there,
  // the back arrow here, a link, or the window coming back after a restart.
  useEffect(() => {
    rememberTeamBoard(teamId, boardId || null)
    if (boardId) keepLastTeamBoard(teamId, boardId)
  }, [teamId, boardId])
  // One open per board to land on, whether or not the page above hands us the same callback.
  const open = useStableCallback(onOpenBoard)

  useEffect(() => {
    if (opening) open(opening)
  }, [opening, open])
  useEffect(() => {
    if (stale) forgetLastTeamBoard(teamId)
  }, [stale, teamId])

  if (boardId)
    return (
      <TeamBoardView
        key={boardId}
        teamId={teamId}
        boardId={boardId}
        canEdit={canEdit}
        onBack={() => {
          setAtList(true)
          onOpenBoard('')
        }}
        // A board the page chose itself that cannot be read is not news to break to anyone:
        // the list takes over. One asked for by name still says what happened.
        onGone={
          landed === boardId
            ? () => {
                forgetLastTeamBoard(teamId, boardId)
                onOpenBoard('')
              }
            : undefined
        }
        onOpenConversation={onOpenConversation}
      />
    )

  // A board is opening: the list would be a frame of the wrong page on the way there.
  if (opening) return <div className="flex-1" aria-busy />

  return (
    <TeamBoardsList
      teamId={teamId}
      // A board asked for by name here, not landed on: it says so itself if it is gone.
      onOpenBoard={(id) => {
        setLanded(null)
        onOpenBoard(id)
      }}
    />
  )
}
