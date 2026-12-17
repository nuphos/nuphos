import type { PointSnapshotResult, PointWindow } from './point-helper.ts'

// Point and Ask: a global shortcut pictures what the pointer is over and opens the HUD, where
// the question is asked, read and sent. Electron stays in point-and-ask.ts so this runs under
// node --test.

/** The shortcuts offered; the first is the default. */
export const POINT_SHORTCUTS = ['Control+Alt+Space', 'Control+Shift+Space', 'Shift+Command+Space']
export const POINT_SHORTCUT = POINT_SHORTCUTS[0]

/** The switch and the shortcut a saved file holds; off with the default shortcut unless set. */
export function pointPreference(read: () => string) {
  let saved: unknown

  try {
    saved = JSON.parse(read())
  } catch {
    // Never set, or not JSON.
  }
  const { enabled, shortcut } = (typeof saved === 'object' && saved ? saved : {}) as {
    enabled?: unknown
    shortcut?: unknown
  }

  return {
    enabled: enabled === true,
    shortcut: POINT_SHORTCUTS.find((item) => item === shortcut) ?? POINT_SHORTCUT,
  }
}

export type PointShortcuts = {
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
}

/** What the shortcut caught: where the pointer was, and its picture or why there is none. */
export type PointCapture = { point: { x: number; y: number }; picture: PointSnapshotResult }

type Deps = {
  shortcuts: PointShortcuts
  cursor: () => { x: number; y: number }
  snapshot: (point: { x: number; y: number }) => Promise<PointSnapshotResult>
  /** Shows the HUD for a capture, or passes a key on to the one on screen. */
  hud: { open(capture: PointCapture): void; key(key: 'shortcut' | 'escape'): void }
  /** Sends the question with its picture, into the task when one is named. */
  deliver: (chat: { prompt: string; files: string[]; sessionId?: string }) => void
  remove: (file: string) => void
}

/** The question as sent: what was asked, then what the marker in the picture points at. */
export function pointMessage(question: string, window: PointWindow | null) {
  if (!window) return question.trim()
  const title = window.title ? ` — "${window.title}"` : ''

  return `${question.trim()}\n\nPointed at: ${window.app}${title}`
}

const FAILED = { ok: false, error: 'failed' } as const

export function createPointAndAsk(deps: Deps) {
  /** The shortcut held, or null while off or when another app holds it. */
  let held: string | null = null
  let capturing = false
  /** The question on screen, from the shortcut until it is sent or cancelled. */
  let open: PointCapture | null = null

  async function capture(point: { x: number; y: number }) {
    capturing = true
    try {
      return await deps.snapshot(point).catch(() => FAILED)
    } finally {
      capturing = false
    }
  }

  function show(next: PointCapture) {
    // Escape is taken from every other app, so only while a question is open.
    if (!open) deps.shortcuts.register('Escape', () => deps.hud.key('escape'))
    open = next
    deps.hud.open(next)
  }

  /** Lets the question go; the HUD may still say it was sent. */
  function release() {
    if (!open) return
    open = null
    deps.shortcuts.unregister('Escape')
  }

  async function ask() {
    // Pressed again while asking: the HUD stops the recording.
    if (open) {
      deps.hud.key('shortcut')

      return
    }
    if (capturing) return
    const point = deps.cursor()

    show({ point, picture: await capture(point) })
  }

  return {
    ask,
    /** Pictures the same spot again, after a capture that failed. */
    async retry() {
      if (!open || open.picture.ok || capturing) return
      const { point } = open
      const picture = await capture(point)

      if (open) show({ point, picture })
    },
    /** Sends the question; false when there is no picture or no question to send. */
    send(question: string, sessionId: string | null) {
      const picture = open?.picture

      if (!picture?.ok || !question.trim()) return false
      deps.deliver({
        prompt: pointMessage(question, picture.window),
        files: [picture.file],
        ...(sessionId ? { sessionId } : {}),
      })
      release()

      return true
    },
    cancel() {
      const picture = open?.picture

      if (picture?.ok) deps.remove(picture.file)
      release()
    },
    /** Whether the shortcut is held: false when off, or when another app holds it. */
    get registered() {
      return held !== null
    },
    setEnabled(enabled: boolean, shortcut = POINT_SHORTCUT) {
      if (held && (!enabled || held !== shortcut)) {
        deps.shortcuts.unregister(held)
        held = null
      }
      if (enabled && !held && deps.shortcuts.register(shortcut, () => void ask())) held = shortcut
    },
  }
}
