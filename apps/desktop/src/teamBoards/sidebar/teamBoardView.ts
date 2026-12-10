import { useSyncExternalStore } from 'react'

// What this window remembers about the Boards list in the sidebar: which folders
// are shown closed, and which board was opened last. The folders themselves and
// where each board sits are the server's.

const listeners = new Set<() => void>()
const folded = new Map<string, readonly string[]>()
const selected = new Map<string, string>()
const EMPTY: readonly string[] = []
const key = (teamId: string) => `nuphos.teamBoards.foldedFolders.${teamId}`

function subscribe(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function emit() {
  for (const listener of listeners) listener()
}

function readFolded(teamId: string): readonly string[] {
  const cached = folded.get(teamId)

  if (cached) return cached
  let ids = EMPTY

  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(teamId)) ?? '[]')

    if (Array.isArray(value)) ids = value.filter((id): id is string => typeof id === 'string')
  } catch {
    /* Storage is optional: every folder starts open. */
  }
  folded.set(teamId, ids)

  return ids
}

export function toggleTeamBoardFolderFold(teamId: string, folderId: string) {
  const current = readFolded(teamId)
  const next = current.includes(folderId)
    ? current.filter((id) => id !== folderId)
    : [...current, folderId]

  folded.set(teamId, next)
  try {
    localStorage.setItem(key(teamId), JSON.stringify(next))
  } catch {
    /* Storage is optional: the fold lasts as long as the window. */
  }
  emit()
}

export function useFoldedTeamBoardFolders(teamId: string) {
  return useSyncExternalStore(subscribe, () => readFolded(teamId))
}

export function rememberTeamBoard(teamId: string, boardId: string | null) {
  if ((selected.get(teamId) ?? null) === boardId) return
  if (boardId) selected.set(teamId, boardId)
  else selected.delete(teamId)
  emit()
}

export function selectedTeamBoard(teamId: string) {
  return selected.get(teamId) ?? null
}

export function useSelectedTeamBoard(teamId: string) {
  return useSyncExternalStore(subscribe, () => selectedTeamBoard(teamId))
}

// The board each team last had open, kept across restarts: a switch to Boards lands on it.
const last = new Map<string, string | null>()
const lastKey = (teamId: string) => `nuphos.teamBoards.lastBoard.${teamId}`

export function lastTeamBoard(teamId: string): string | null {
  if (last.has(teamId)) return last.get(teamId) ?? null
  let boardId: string | null = null

  try {
    boardId = localStorage.getItem(lastKey(teamId))
  } catch {
    /* Storage is optional: a switch shows the list. */
  }
  last.set(teamId, boardId)

  return boardId
}

function writeLastTeamBoard(teamId: string, boardId: string | null) {
  last.set(teamId, boardId)
  try {
    if (boardId) localStorage.setItem(lastKey(teamId), boardId)
    else localStorage.removeItem(lastKey(teamId))
  } catch {
    /* Storage is optional: the board is remembered as long as the window. */
  }
  emit()
}

export function keepLastTeamBoard(teamId: string, boardId: string) {
  if (lastTeamBoard(teamId) !== boardId) writeLastTeamBoard(teamId, boardId)
}

/** Deleted, or no longer this member's to read: not where the next switch lands. */
export function forgetLastTeamBoard(teamId: string, boardId?: string) {
  const current = lastTeamBoard(teamId)

  if (current && (!boardId || current === boardId)) writeLastTeamBoard(teamId, null)
}

export function useLastTeamBoard(teamId: string) {
  return useSyncExternalStore(subscribe, () => lastTeamBoard(teamId))
}
