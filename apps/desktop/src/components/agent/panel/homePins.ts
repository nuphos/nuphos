import type { HomeLayout, HomeRunner } from '../../../types/team.ts'

export const runnerKey = (runner: HomeRunner) => `${runner.boardId}/${runner.itemId}`
/** A pinned runner's card's grid key. */
export const pinKey = (runner: HomeRunner) => `runner:${runnerKey(runner)}`

/** The layout without the pins whose cards are in `keys`. */
export function withoutPins(layout: HomeLayout, keys: ReadonlySet<string>): HomeLayout {
  return {
    ...layout,
    ...(layout.runners && { runners: layout.runners.filter((pin) => !keys.has(pinKey(pin))) }),
  }
}
