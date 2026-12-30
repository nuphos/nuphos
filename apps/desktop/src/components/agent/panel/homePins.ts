import { panelKey } from './homeWidgetSettings'

import type { HomeLayout, HomePanel, HomeRunner } from '../../../types/team.ts'

export const runnerKey = (runner: HomeRunner) => `${runner.boardId}/${runner.itemId}`
/** Something pinned to home, and its card's grid key. */
export type HomePin = HomePanel | HomeRunner
export const pinKey = (pin: HomePin) =>
  'boardId' in pin ? `runner:${runnerKey(pin)}` : `panel:${panelKey(pin)}`

/** The layout without the pins whose cards are in `keys`. */
export function withoutPins(layout: HomeLayout, keys: ReadonlySet<string>): HomeLayout {
  const kept = (pin: HomePin) => !keys.has(pinKey(pin))

  return {
    ...layout,
    panels: layout.panels.filter(kept),
    ...(layout.runners && { runners: layout.runners.filter(kept) }),
  }
}
