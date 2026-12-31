// Team Boards (#5413): a team's HTML pages and the JSON items they work on, under
// /teams/:teamId/boards. Viewers read; Editors and Administrators write.
import { call } from './client.ts'
import { requirePathId } from './request-path.ts'

const boards = (teamId: string) => `/teams/${requirePathId(teamId, 'teamId')}/boards`
const board = (teamId: string, boardId: string) =>
  `${boards(teamId)}/${requirePathId(boardId, 'boardId')}`
const item = (teamId: string, boardId: string, itemId: string) =>
  `${board(teamId, boardId)}/items/${requirePathId(itemId, 'itemId')}`

export async function teamBoardsList(teamId: string): Promise<unknown> {
  const data = await call<{ boards?: unknown[] }>('GET', boards(teamId))

  return data.boards ?? []
}

export async function teamBoardGet(teamId: string, boardId: string): Promise<unknown> {
  return call('GET', board(teamId, boardId))
}

export async function teamBoardUpdate(
  teamId: string,
  boardId: string,
  input: unknown,
): Promise<unknown> {
  return call('PATCH', board(teamId, boardId), input, { retry: false })
}

export async function teamBoardDelete(teamId: string, boardId: string): Promise<void> {
  await call('DELETE', board(teamId, boardId), undefined, { retry: false })
}

export async function teamBoardItems(teamId: string, boardId: string): Promise<unknown> {
  const data = await call<{ items?: unknown[] }>('GET', `${board(teamId, boardId)}/items`)

  return data.items ?? []
}

export async function teamBoardItemCreate(
  teamId: string,
  boardId: string,
  data: unknown,
): Promise<unknown> {
  return call('POST', `${board(teamId, boardId)}/items`, { data }, { retry: false })
}

/** Replaces the item's data if it is still at `version`; a stale one is a 409. */
export async function teamBoardItemUpdate(
  teamId: string,
  boardId: string,
  itemId: string,
  version: number,
  data: unknown,
): Promise<unknown> {
  return call('PATCH', item(teamId, boardId, itemId), { version, data }, { retry: false })
}

export async function teamBoardItemDelete(
  teamId: string,
  boardId: string,
  itemId: string,
  version: number,
): Promise<void> {
  await call('DELETE', item(teamId, boardId, itemId), { version }, { retry: false })
}

/** The Bot this Board wakes, for the confirmation shown before waking it. */
export function teamBoardWakeTarget(teamId: string, boardId: string) {
  return call('GET', `${board(teamId, boardId)}/wake`)
}

/** Wakes the Board's Bot once per `requestId`, so a repeat after a lost reply is safe. */
export function teamBoardWake(teamId: string, boardId: string, input: unknown) {
  return call('POST', `${board(teamId, boardId)}/wake`, input, { retry: false })
}

export function teamBoardWakeStatus(teamId: string, boardId: string, requestId: string) {
  return call('GET', `${board(teamId, boardId)}/wake/${requirePathId(requestId, 'requestId')}`)
}

/** The board's runner scripts and whether each is running; the app has no use for their code. */
export async function teamBoardRunners(teamId: string, boardId: string) {
  const data = await call<{ runners: { id: string; running: boolean }[] }>(
    'GET',
    `${board(teamId, boardId)}/runners`,
  )

  return data.runners.map(({ id, running }) => ({ id, running }))
}

/** Starts one run. Its result lands in the runner's item; one already in flight is a 409. */
export async function teamBoardRunnerRun(
  teamId: string,
  boardId: string,
  runnerId: string,
): Promise<void> {
  const path = `${board(teamId, boardId)}/runners/${requirePathId(runnerId, 'runnerId')}/run`

  await call('POST', path, undefined, { retry: false })
}

const folders = (teamId: string) => `/teams/${requirePathId(teamId, 'teamId')}/board-folders`
const folder = (teamId: string, folderId: string) =>
  `${folders(teamId)}/${requirePathId(folderId, 'folderId')}`

export async function teamBoardFolders(teamId: string) {
  const data = await call<{ folders: unknown[] }>('GET', folders(teamId))

  return data.folders
}

export function teamBoardFolderCreate(teamId: string, name: string) {
  return call('POST', folders(teamId), { name }, { retry: false })
}

export function teamBoardFolderRename(teamId: string, folderId: string, name: string) {
  return call('PATCH', folder(teamId, folderId), { name }, { retry: false })
}

export function teamBoardFolderDelete(teamId: string, folderId: string) {
  return call('DELETE', folder(teamId, folderId), undefined, { retry: false })
}
