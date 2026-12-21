type Bounds = { x: number; y: number; width: number; height: number }

type GestureWindow = {
  isDestroyed(): boolean
  isVisible(): boolean
  getBounds(): Bounds
}

/**
 * The window a trackpad gesture belongs to. macOS delivers scroll events to
 * the window under the pointer even while the app is in the background, when
 * no window has focus. Fall back to the focused window for a pointer that is
 * outside every window.
 */
export function gestureWindow<T extends GestureWindow>(
  windows: readonly T[],
  cursor: { x: number; y: number },
  focused: T | null,
): T | null {
  const live = windows.filter((win) => !win.isDestroyed() && win.isVisible())
  const under = live.filter((win) => {
    const { x, y, width, height } = win.getBounds()

    return cursor.x >= x && cursor.x < x + width && cursor.y >= y && cursor.y < y + height
  })

  // Overlapping windows: the focused one is the one in front, if it is among them.
  if (focused && under.includes(focused)) return focused

  return under[0] ?? (focused && !focused.isDestroyed() ? focused : null)
}
