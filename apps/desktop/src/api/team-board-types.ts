// Team Boards (#5413) as the official API returns them.

export type TeamBoardVisibility = 'private' | 'team' | 'members'
export type TeamBoardAccess = 'view' | 'edit'
export type TeamBoardMember = { userId: string; access: TeamBoardAccess }

export type TeamBoardSummary = {
  id: string
  title: string
  /** The Bot the board belongs to, when it was made for one. */
  botId: string | null
  folderId?: string | null
  /** How many runners it has; absent from a server that does not count them. */
  runnerCount?: number
  createdAt: string
  updatedAt: string
  /**
   * Who sees the board and what this member may do with it. A backend from before
   * Boards had visibility sends none of these: every board is the team's there.
   */
  visibility?: TeamBoardVisibility
  /** The member who holds the board, or null when an Administrator does. */
  createdBy?: string | null
  members?: TeamBoardMember[]
  access?: TeamBoardAccess
  canShare?: boolean
  canDelete?: boolean
}

export type TeamBoardUpdate = {
  title?: string
  folderId?: string | null
  visibility?: TeamBoardVisibility
  /** The whole list of named members; only goes with `members` visibility. */
  members?: TeamBoardMember[]
}

export type TeamBoard = TeamBoardSummary & { html: string }

/** One JSON record on a board; `version` guards a write against a newer one. */
export type TeamBoardItem = {
  id: string
  version: number
  data: Record<string, unknown>
}

/** A script that writes into the item with its id, on a schedule or when someone runs it. */
export type TeamBoardRunner = { id: string; running: boolean }

export type TeamBoardFolder = { id: string; name: string }
/** A Board (`boardId`) or the team's folders that changed, pushed on the team's change stream. */
export type TeamBoardChange = { teamId: string; boardId?: string }
