/** The replayed key carries the time of the press it repeats; a person needs far longer. */
const REPLAY_MS = 20

let lastImeEscape = -Infinity

/**
 * Whether an Escape keydown belongs to the input method, not to the page. Call it only for Escape.
 *
 * Escape that ends a composition reaches the page twice on macOS: once while composing, then again
 * for the same press, right after `compositionend`, as a plain Escape. Only the time tells that
 * second event from a new press, so this remembers when the input method last took one. Several
 * listeners may ask about the same event and get the same answer.
 */
export function isImeEscape(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'timeStamp'>) {
  if (event.isComposing || event.keyCode === 229) {
    lastImeEscape = event.timeStamp

    return true
  }

  return event.timeStamp - lastImeEscape < REPLAY_MS
}
