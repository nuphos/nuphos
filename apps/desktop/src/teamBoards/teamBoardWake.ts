// `nuphos.wake` as the host takes it from a Board page: the page may only ask. It needs a click
// in the page, one question is open at a time, and the person answers it outside the frame.
import { ITEM_ID, TeamBoardHostError } from './teamBoardHost.ts'

import type { TeamBoardItem } from '../api/team-board-types.ts'

export type TeamBoardWakeAsk = { action: string; itemIds: string[] }

/** Questions a page may put to the person in a minute, answered or not. */
export const TEAM_BOARD_WAKE_ASKS_PER_MINUTE = 5

const MAX_ACTION = 200
const MAX_ITEMS = 64
// One visible line: line breaks and direction overrides could fake what the person confirms.
const ONE_LINE = /^[^\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]+$/u

const isId = (id: unknown): id is string => typeof id === 'string' && ITEM_ID.test(id)

function readAsk([rawAction, rawItemIds = []]: unknown[]): TeamBoardWakeAsk {
  const action = typeof rawAction === 'string' ? rawAction.trim() : ''

  if (action.length > MAX_ACTION || !ONE_LINE.test(action))
    throw new TeamBoardHostError('invalid_request', 'action')
  if (!Array.isArray(rawItemIds) || !rawItemIds.every(isId))
    throw new TeamBoardHostError('invalid_request', 'itemIds')
  const itemIds = [...new Set(rawItemIds)]

  if (itemIds.length > MAX_ITEMS) throw new TeamBoardHostError('invalid_request', 'itemIds')

  return { action, itemIds }
}

/** Passes a page's wake on to `ask`, which settles once the person has answered. */
export function createTeamBoardWake<Receipt>({
  ask,
  isUserActing,
  now = Date.now,
}: {
  ask: (wake: TeamBoardWakeAsk) => Promise<Receipt>
  isUserActing: () => boolean
  now?: () => number
}) {
  let open = false
  let asked: number[] = []

  return async function wake(args: unknown[]): Promise<Receipt> {
    const request = readAsk(args)

    if (!isUserActing())
      throw new TeamBoardHostError('user_action_required', 'Call nuphos.wake from a click.')
    if (open) throw new TeamBoardHostError('wake_pending', 'Another wake is being confirmed.')
    const at = now()

    asked = asked.filter((time) => time > at - 60_000)
    if (asked.length >= TEAM_BOARD_WAKE_ASKS_PER_MINUTE)
      throw new TeamBoardHostError('rate_limited', 'Too many wakes; try again in a minute.')
    asked.push(at)
    open = true
    try {
      return await ask(request)
    } finally {
      open = false
    }
  }
}

/** What to call an item when asking about it: the name its data gives, or else its id. */
export function teamBoardItemLabel({ id, data }: TeamBoardItem): string {
  const names = [data.title, data.name, data.label, data.text]
  const name = names.find((value) => typeof value === 'string' && value.trim())

  return typeof name === 'string' ? name.trim().slice(0, 200) : id
}
