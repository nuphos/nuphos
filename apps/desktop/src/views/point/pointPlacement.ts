/**
 * Where the Point and Ask HUD draws, in points relative to the display it covers. The card is
 * fixed where the shortcut was pressed: 36 right of and 40 below the pointer, flipped to the
 * left or above where it would run off the display, and never past its edges.
 */

type Size = { width: number; height: number }
type Point = { x: number; y: number }

const OFFSET = { x: 36, y: 40 }

/** Kept clear of the display's edges, and of the Sent notice's corner. */
export const EDGE = 16

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

export function cardPosition(point: Point, card: Size, display: Size): Point {
  const right = point.x + OFFSET.x
  const below = point.y + OFFSET.y
  const x = right + card.width + EDGE > display.width ? point.x - OFFSET.x - card.width : right
  const y = below + card.height + EDGE > display.height ? point.y - OFFSET.y - card.height : below

  return {
    x: clamp(x, EDGE, display.width - card.width - EDGE),
    y: clamp(y, EDGE, display.height - card.height - EDGE),
  }
}

/** What the outline's label and the cards call the pointed window: "App — Title". */
export function windowName(window: { app: string; title: string }) {
  return window.title ? `${window.app} — ${window.title}` : window.app
}

/** An Electron accelerator ('Control+Alt+Space') as a Kbd combo ('ctrl+alt+Space'). */
export const shortcutCombo = (accelerator: string) =>
  accelerator.replace('Control', 'ctrl').replace('Command', 'mod')
