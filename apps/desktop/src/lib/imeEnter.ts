/**
 * Whether an Enter keydown only confirms what the input method is composing, so it must not act.
 * Some browsers end the composition first and report it by `keyCode` 229 alone.
 */
export function isImeEnter(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) {
  return event.isComposing || event.keyCode === 229
}
