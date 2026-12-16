import type { PointSnapshotResult, PointWindow } from './point-helper.ts'

// Point and Ask: a global shortcut pictures what the pointer is over and opens a new task with
// that picture attached. Electron stays in point-and-ask.ts so this runs under node --test.

export const POINT_SHORTCUT = 'Control+Alt+Space'

export type PointShortcuts = {
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
}

type Deps = {
  shortcuts: PointShortcuts
  cursor: () => { x: number; y: number }
  snapshot: (point: { x: number; y: number }) => Promise<PointSnapshotResult>
  /** Opens a new task with the prompt and files in its composer. */
  deliver: (chat: { prompt: string; files: string[] }) => void
  remove: (file: string) => void
}

/** Says in the task what the marker in the picture points at. */
export function pointPrompt(window: PointWindow | null) {
  if (!window) return 'Pointed at the marker in the attached screenshot'
  const title = window.title ? ` — "${window.title}"` : ''

  return `Pointed at: ${window.app}${title} (marker in the attached screenshot)`
}

export function createPointAndAsk(deps: Deps) {
  let registered = false
  /** The picture on its way, if any. */
  let asking: { cancelled: boolean } | null = null

  async function ask() {
    if (asking) return
    const current = { cancelled: false }

    asking = current
    // Escape is taken from every other app, so only while a picture is on its way.
    deps.shortcuts.register('Escape', () => {
      current.cancelled = true
    })
    try {
      const picture = await deps
        .snapshot(deps.cursor())
        .catch(() => ({ ok: false, error: 'failed' }) as const)

      if (!picture.ok) console.warn('Point and Ask: no picture:', picture.error)
      else if (current.cancelled) deps.remove(picture.file)
      else deps.deliver({ prompt: pointPrompt(picture.window), files: [picture.file] })
    } finally {
      deps.shortcuts.unregister('Escape')
      // eslint-disable-next-line require-atomic-updates -- the asking guard leaves one writer
      asking = null
    }
  }

  return {
    ask,
    /** Whether the shortcut is held: false when off, or when another app holds it. */
    get registered() {
      return registered
    },
    setEnabled(enabled: boolean) {
      if (enabled && !registered) {
        registered = deps.shortcuts.register(POINT_SHORTCUT, () => void ask())
      }
      if (!enabled && registered) {
        deps.shortcuts.unregister(POINT_SHORTCUT)
        registered = false
      }
    },
  }
}
