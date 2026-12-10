import { ipcRenderer } from 'electron'

// Team Boards (#5413) over the official API, and the pushes saying one changed.
export const teamBoardsApi = {
  teamBoardFolders: (teamId: string) => ipcRenderer.invoke('teamBoards:folders', teamId),
  teamBoardFolderCreate: (teamId: string, name: string) =>
    ipcRenderer.invoke('teamBoards:createFolder', teamId, name),
  teamBoardFolderRename: (teamId: string, id: string, name: string) =>
    ipcRenderer.invoke('teamBoards:renameFolder', teamId, id, name),
  teamBoardFolderDelete: (teamId: string, id: string) =>
    ipcRenderer.invoke('teamBoards:deleteFolder', teamId, id),
  teamBoardsList: (teamId: string) => ipcRenderer.invoke('teamBoards:list', teamId),
  teamBoardCreate: (teamId: string, input: { title: string; html: string }) =>
    ipcRenderer.invoke('teamBoards:create', teamId, input),
  teamBoardGet: (teamId: string, boardId: string) =>
    ipcRenderer.invoke('teamBoards:get', teamId, boardId),
  teamBoardUpdate: (
    teamId: string,
    boardId: string,
    input: { title?: string; folderId?: string | null },
  ) => ipcRenderer.invoke('teamBoards:update', teamId, boardId, input),
  teamBoardDelete: (teamId: string, boardId: string) =>
    ipcRenderer.invoke('teamBoards:delete', teamId, boardId),
  teamBoardItems: (teamId: string, boardId: string) =>
    ipcRenderer.invoke('teamBoards:items', teamId, boardId),
  teamBoardItemCreate: (teamId: string, boardId: string, data: unknown) =>
    ipcRenderer.invoke('teamBoards:createItem', teamId, boardId, data),
  teamBoardItemUpdate: (
    teamId: string,
    boardId: string,
    itemId: string,
    version: number,
    data: unknown,
  ) => ipcRenderer.invoke('teamBoards:updateItem', teamId, boardId, itemId, { version, data }),
  teamBoardItemDelete: (teamId: string, boardId: string, itemId: string, version: number) =>
    ipcRenderer.invoke('teamBoards:deleteItem', teamId, boardId, itemId, version),
  onTeamBoardChanges: (cb: (change: { teamId: string; boardId?: string }) => void) => {
    const handler = (_e: unknown, change: { teamId: string; boardId?: string }) => cb(change)

    ipcRenderer.on('teamBoards:changed', handler)

    return () => ipcRenderer.off('teamBoards:changed', handler)
  },
}
