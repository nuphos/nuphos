// Team Boards (#5413) as the official API returns them.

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
}

export type TeamBoard = TeamBoardSummary & { html: string }

/** One JSON record on a board; `version` guards a write against a newer one. */
export type TeamBoardItem = {
  id: string
  version: number
  data: Record<string, unknown>
}

/** The Bot a Board wakes. */
export type TeamBoardWakeTarget = { botId: string; botName: string }

/** One confirmed wake; a repeat with the same `requestId` never wakes the Bot twice. */
export type TeamBoardWakeInput = {
  requestId: string
  botId: string
  action: string
  itemIds: string[]
}

/** `queued` until the Bot's turn for it ends, then `delivered` or `failed`. */
export type TeamBoardWakeReceipt = {
  requestId: string
  status: 'queued' | 'delivered' | 'failed'
}

/** A script that writes into the item with its id, on a schedule or when someone runs it. */
export type TeamBoardRunner = { id: string; running: boolean }

export type TeamBoardFolder = { id: string; name: string }
/** A Board (`boardId`) or the team's folders that changed, pushed on the team's change stream. */
export type TeamBoardChange = { teamId: string; boardId?: string }
