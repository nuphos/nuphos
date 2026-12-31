import type { TeamBoardChange, TeamBoardWakeInput } from './team-board-types'

export const teamBoardsApi = {
  teamBoardFolders: (teamId: string) => window.api.teamBoardFolders(teamId),
  teamBoardFolderCreate: (teamId: string, name: string) =>
    window.api.teamBoardFolderCreate(teamId, name),
  teamBoardFolderRename: (teamId: string, id: string, name: string) =>
    window.api.teamBoardFolderRename(teamId, id, name),
  teamBoardFolderDelete: (teamId: string, id: string) =>
    window.api.teamBoardFolderDelete(teamId, id),
  teamBoardsList: (teamId: string) => window.api.teamBoardsList(teamId),
  teamBoardGet: (teamId: string, boardId: string) => window.api.teamBoardGet(teamId, boardId),
  teamBoardUpdate: (
    teamId: string,
    boardId: string,
    input: { title?: string; folderId?: string | null },
  ) => window.api.teamBoardUpdate(teamId, boardId, input),
  teamBoardDelete: (teamId: string, boardId: string) => window.api.teamBoardDelete(teamId, boardId),
  teamBoardItems: (teamId: string, boardId: string) => window.api.teamBoardItems(teamId, boardId),
  teamBoardItemCreate: (teamId: string, boardId: string, data: unknown) =>
    window.api.teamBoardItemCreate(teamId, boardId, data),
  teamBoardItemUpdate: (
    teamId: string,
    boardId: string,
    itemId: string,
    version: number,
    data: unknown,
  ) => window.api.teamBoardItemUpdate(teamId, boardId, itemId, version, data),
  teamBoardItemDelete: (teamId: string, boardId: string, itemId: string, version: number) =>
    window.api.teamBoardItemDelete(teamId, boardId, itemId, version),
  teamBoardWakeTarget: (teamId: string, boardId: string) =>
    window.api.teamBoardWakeTarget(teamId, boardId),
  teamBoardWake: (teamId: string, boardId: string, input: TeamBoardWakeInput) =>
    window.api.teamBoardWake(teamId, boardId, input),
  teamBoardWakeStatus: (teamId: string, boardId: string, requestId: string) =>
    window.api.teamBoardWakeStatus(teamId, boardId, requestId),
  teamBoardRunners: (teamId: string, boardId: string) =>
    window.api.teamBoardRunners(teamId, boardId),
  teamBoardRunnerRun: (teamId: string, boardId: string, runnerId: string) =>
    window.api.teamBoardRunnerRun(teamId, boardId, runnerId),
  onTeamBoardChanges: (cb: (change: TeamBoardChange) => void) => window.api.onTeamBoardChanges(cb),
}
