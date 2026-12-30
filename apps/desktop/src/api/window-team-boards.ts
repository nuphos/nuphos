import type {
  TeamBoard,
  TeamBoardChange,
  TeamBoardItem,
  TeamBoardFolder,
  TeamBoardRunner,
  TeamBoardSummary,
} from './team-board-types'

export type WindowTeamBoardsApi = {
  teamBoardFolders(teamId: string): Promise<TeamBoardFolder[]>
  teamBoardFolderCreate(teamId: string, name: string): Promise<TeamBoardFolder>
  teamBoardFolderRename(teamId: string, id: string, name: string): Promise<TeamBoardFolder>
  teamBoardFolderDelete(teamId: string, id: string): Promise<void>
  teamBoardsList(teamId: string): Promise<TeamBoardSummary[]>
  teamBoardGet(teamId: string, boardId: string): Promise<TeamBoard>
  teamBoardUpdate(
    teamId: string,
    boardId: string,
    input: { title?: string; folderId?: string | null },
  ): Promise<TeamBoard>
  teamBoardDelete(teamId: string, boardId: string): Promise<void>
  teamBoardItems(teamId: string, boardId: string): Promise<TeamBoardItem[]>
  teamBoardItemCreate(teamId: string, boardId: string, data: unknown): Promise<TeamBoardItem>
  teamBoardItemUpdate(
    teamId: string,
    boardId: string,
    itemId: string,
    version: number,
    data: unknown,
  ): Promise<TeamBoardItem>
  teamBoardItemDelete(
    teamId: string,
    boardId: string,
    itemId: string,
    version: number,
  ): Promise<void>
  teamBoardRunners(teamId: string, boardId: string): Promise<TeamBoardRunner[]>
  teamBoardRunnerRun(teamId: string, boardId: string, runnerId: string): Promise<void>
  onTeamBoardChanges(cb: (change: TeamBoardChange) => void): () => void
}
