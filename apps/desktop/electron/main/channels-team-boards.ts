import * as atlas from '../atlas'

// Team Boards: the list, a board and its metadata, its items and its runners.
export const teamBoardChannels = {
  'teamBoards:folders': (_e: unknown, teamId: string) => atlas.teamBoardFolders(teamId),
  'teamBoards:createFolder': (_e: unknown, teamId: string, name: string) =>
    atlas.teamBoardFolderCreate(teamId, name),
  'teamBoards:renameFolder': (_e: unknown, teamId: string, id: string, name: string) =>
    atlas.teamBoardFolderRename(teamId, id, name),
  'teamBoards:deleteFolder': (_e: unknown, teamId: string, id: string) =>
    atlas.teamBoardFolderDelete(teamId, id),
  'teamBoards:list': (_e: unknown, teamId: string) => atlas.teamBoardsList(teamId),
  'teamBoards:get': (_e: unknown, teamId: string, boardId: string) =>
    atlas.teamBoardGet(teamId, boardId),
  'teamBoards:update': (_e: unknown, teamId: string, boardId: string, input: unknown) =>
    atlas.teamBoardUpdate(teamId, boardId, input),
  'teamBoards:delete': (_e: unknown, teamId: string, boardId: string) =>
    atlas.teamBoardDelete(teamId, boardId),
  'teamBoards:items': (_e: unknown, teamId: string, boardId: string) =>
    atlas.teamBoardItems(teamId, boardId),
  'teamBoards:createItem': (_e: unknown, teamId: string, boardId: string, data: unknown) =>
    atlas.teamBoardItemCreate(teamId, boardId, data),
  'teamBoards:updateItem': (
    _e: unknown,
    teamId: string,
    boardId: string,
    itemId: string,
    input: { version: number; data: unknown },
  ) => atlas.teamBoardItemUpdate(teamId, boardId, itemId, input.version, input.data),
  'teamBoards:deleteItem': (
    _e: unknown,
    teamId: string,
    boardId: string,
    itemId: string,
    version: number,
  ) => atlas.teamBoardItemDelete(teamId, boardId, itemId, version),
  'teamBoards:wakeTarget': (_e: unknown, teamId: string, boardId: string) =>
    atlas.teamBoardWakeTarget(teamId, boardId),
  'teamBoards:wake': (_e: unknown, teamId: string, boardId: string, input: unknown) =>
    atlas.teamBoardWake(teamId, boardId, input),
  'teamBoards:wakeStatus': (_e: unknown, teamId: string, boardId: string, requestId: string) =>
    atlas.teamBoardWakeStatus(teamId, boardId, requestId),
  'teamBoards:runners': (_e: unknown, teamId: string, boardId: string) =>
    atlas.teamBoardRunners(teamId, boardId),
  'teamBoards:runRunner': (_e: unknown, teamId: string, boardId: string, runnerId: string) =>
    atlas.teamBoardRunnerRun(teamId, boardId, runnerId),
}
