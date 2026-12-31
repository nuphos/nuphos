// What the host does with a Board page's calls: they reach only that board's
// items, through the signed-in user's own access, at a bounded rate.
import { parseAtlasError } from '../api/errors.ts'

import type { TeamBoardRequest } from './teamBoardSandbox.ts'
import type { TeamBoardItem } from '../api/team-board-types.ts'

/** The calls a board page may make, bound to one team. */
export type TeamBoardItemsApi = {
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
}

/** What goes back to the page on its port. */
export type TeamBoardReply =
  | { type: 'result'; id: number; ok: true; value: unknown }
  | { type: 'result'; id: number; ok: false; error: { code: string; message: string } }

/** Writes a page may make in a minute, so a page in a loop cannot flood the team. */
export const TEAM_BOARD_WRITES_PER_MINUTE = 60

export class TeamBoardHostError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const ITEM_ID = /^[A-Za-z0-9_-]{1,128}$/

function itemId(value: unknown): string {
  // Item ids come from Board HTML and end up in a request path, so only plain id characters pass.
  if (typeof value !== 'string' || !ITEM_ID.test(value))
    throw new TeamBoardHostError('invalid_request', 'id')

  return value
}

function version(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1)
    throw new TeamBoardHostError('invalid_request', 'version')

  return value as number
}

function data(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new TeamBoardHostError('invalid_request', 'data')

  return value
}

/** Answers one board's page; `now` is the clock the write limit counts by. */
export function createTeamBoardHost({
  teamId,
  boardId,
  api,
  wake,
  now = Date.now,
}: {
  teamId: string
  boardId: string
  api: TeamBoardItemsApi
  /** Asks the person to wake the Board's Bot (teamBoardWake.ts). */
  wake: (args: unknown[]) => Promise<unknown>
  now?: () => number
}) {
  const writes: number[] = []
  const write = () => {
    const at = now()

    while (writes.length && writes[0] <= at - 60_000) writes.shift()
    if (writes.length >= TEAM_BOARD_WRITES_PER_MINUTE)
      throw new TeamBoardHostError('rate_limited', 'Too many writes; try again in a minute.')
    writes.push(at)
  }

  async function run({ op, args }: TeamBoardRequest): Promise<unknown> {
    switch (op) {
      case 'list':
        return api.teamBoardItems(teamId, boardId)
      case 'get': {
        const id = itemId(args[0])
        const found = (await api.teamBoardItems(teamId, boardId)).find((item) => item.id === id)

        if (!found) throw new TeamBoardHostError('not_found', 'Item not found')

        return found
      }
      case 'create': {
        const value = data(args[0])

        write()

        return api.teamBoardItemCreate(teamId, boardId, value)
      }
      case 'update': {
        const [id, at, value] = [itemId(args[0]), version(args[1]), data(args[2])]

        write()

        return api.teamBoardItemUpdate(teamId, boardId, id, at, value)
      }
      case 'remove': {
        const [id, at] = [itemId(args[0]), version(args[1])]

        write()
        await api.teamBoardItemDelete(teamId, boardId, id, at)

        return null
      }
      case 'wake':
        return wake(args)
    }
  }

  /** The reply to one call: its value, or the error's code and message. */
  return async function handle(request: TeamBoardRequest): Promise<TeamBoardReply> {
    try {
      return { type: 'result', id: request.id, ok: true, value: await run(request) }
    } catch (error) {
      if (error instanceof TeamBoardHostError) {
        const { code, message } = error

        return { type: 'result', id: request.id, ok: false, error: { code, message } }
      }
      const parsed = parseAtlasError(error)

      return {
        type: 'result',
        id: request.id,
        ok: false,
        error: { code: parsed.code ?? 'error', message: parsed.message },
      }
    }
  }
}
