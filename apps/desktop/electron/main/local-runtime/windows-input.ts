// A viewer's pointer and keys on this computer's own screen on Windows (windows-screen.ts). There
// is nothing of ours to bundle for this, but the bundle already carries the Cua Driver that Windows
// Computer Use drives this computer with (#5269), so a viewer's events are the same desktop calls
// an agent makes — in screen pixels, which are the driver's own coordinates.
import path from 'node:path'

import { CuaHost } from './cua-host.ts'
import { cuaDriverConfig } from './cua-stream.ts'
import { BUTTONS, MODIFIERS, typed } from './rfb-input.ts'

import type { ServerConfig } from './cua-host.ts'

/** A drag's playback: quick, yet in steps an app still reads as a drag. The driver's own is 500 ms. */
const DRAG_MS = 100
/** A release this close to its press is a click; further off, the person dragged. */
const SLOP = 4
/** Wheel notches per RFB wheel press. */
const TICKS = 3
/** The label the driver sees. Every call is to the whole screen, never to one window. */
const SESSION = 'nuphos-screen'
/** A person at their own screen expects their keys and clicks where they are looking, so input is
 *  delivered as the system's own, not posted to a window's queue. */
const FOREGROUND = { delivery_mode: 'foreground' }
/** Nothing a viewer does needs the driver's approval, so nothing is ever granted. */
const DECLINE = () => Promise.resolve(false)

/** The driver's names for the keys that type nothing. */
const KEYS: Record<number, string> = {
  0xff08: 'backspace',
  0xff09: 'tab',
  0xff0d: 'return',
  0xff1b: 'escape',
  0xff50: 'home',
  0xff51: 'left',
  0xff52: 'up',
  0xff53: 'right',
  0xff54: 'down',
  0xff55: 'pageup',
  0xff56: 'pagedown',
  0xff57: 'end',
  0xffff: 'delete',
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => [0xffbe + index, `f${String(index + 1)}`]),
  ),
}

/** The driver's names for the modifiers a viewer holds. */
const HELD = { shift: 'shift', control: 'ctrl', alt: 'alt', meta: 'win' } as const

/** The wheel, which comes as a press then a release: the press scrolls. */
const WHEEL: [number, string][] = [
  [8, 'up'],
  [16, 'down'],
  [32, 'left'],
  [64, 'right'],
]

/** What a viewer does to this computer, in the screen's own pixels. */
export class WindowsInput {
  /** The bundled driver, or null where the bundle carries none. */
  private readonly driver: ServerConfig | null
  private host: CuaHost | undefined
  /** The handover's own lifetime: aborted when it ends, which is every event's deadline. */
  private readonly handover = new AbortController()
  private buttons = 0
  private press: { x: number; y: number } | undefined
  /** A move is with the driver; a newer position waits here, replacing any older one. */
  private moving = false
  private nextMove: { x: number; y: number } | undefined
  private readonly modifiers = new Set<string>()

  /** `driver` is the bundled Cua Driver, which is this screen's host on Windows (screenHost). */
  constructor(driver: string) {
    this.driver = cuaDriverConfig(path.dirname(driver), false, 'win32')
  }

  /** The viewer is gone: events it already sent are cancelled, and no later one is sent. */
  close(): void {
    this.handover.abort()
    void this.host?.close()
  }

  pointer(mask: number, x: number, y: number): void {
    const changed = mask ^ this.buttons

    // A move still waiting is older than this press or release, and must not land after it.
    if (changed) this.nextMove = undefined
    for (const [bit, button] of BUTTONS)
      if (changed & bit) {
        if (mask & bit) this.press = { x, y }
        else this.release(button, x, y)
      }
    const pressed = mask & ~this.buttons
    const direction = WHEEL.find(([bit]) => pressed & bit)?.[1]

    if (direction) void this.act('scroll', { ...FOREGROUND, x, y, direction, amount: TICKS })
    this.buttons = mask
    // A held pointer moves with its drag.
    if (!mask && !changed) this.move(x, y)
  }

  /** One move at a time, so moves never queue behind each other; the newest goes once it returns. */
  private move(x: number, y: number): void {
    if (this.moving) {
      this.nextMove = { x, y }

      return
    }
    this.moving = true
    void this.act('move_cursor', { x, y }).then(() => {
      this.moving = false
      const next = this.nextMove

      this.nextMove = undefined
      if (next) this.move(next.x, next.y)
    })
  }

  key(down: boolean, keysym: number): void {
    const modifier = MODIFIERS[keysym]

    if (modifier) {
      if (down) this.modifiers.add(HELD[modifier])
      else this.modifiers.delete(HELD[modifier])

      return
    }
    // The driver presses and releases a key in one call, so only the press is sent on.
    if (!down) return
    const modifiers = [...this.modifiers]
    const named = KEYS[keysym]
    const char = typed(keysym)
    // A shortcut (⌃C, ⊞R) is a key press; plain text is typed, shift and all. A shortcut is
    // press_key and never the driver's hotkey: hotkey wants the shortcut's UIA AcceleratorKey and
    // otherwise posts WM_KEYDOWN/WM_KEYUP, which a modern XAML app (Notepad and the other inbox
    // apps) publishes none of and ignores, while press_key's SendInput it does read.
    const shortcut = modifiers.some((held) => held !== 'shift')

    if (named) void this.act('press_key', { ...FOREGROUND, key: named, modifiers })
    else if (char && shortcut)
      void this.act('press_key', { ...FOREGROUND, key: char.toLowerCase(), modifiers })
    else if (char) void this.act('type_text', { ...FOREGROUND, text: char })
  }

  /** A release near its press is a click; further off, the person dragged from there to here. */
  private release(button: string, x: number, y: number): void {
    const from = this.press

    this.press = undefined
    if (!from) return
    if (Math.abs(from.x - x) <= SLOP && Math.abs(from.y - y) <= SLOP)
      void this.act('click', { ...FOREGROUND, x, y, button })
    else
      void this.act('drag', {
        ...FOREGROUND,
        from_x: from.x,
        from_y: from.y,
        to_x: x,
        to_y: y,
        button,
        duration_ms: DRAG_MS,
      })
  }

  /**
   * One driver call on the whole screen. The driver starts at the first event and exits when idle.
   * Every call carries the handover's signal, so an event still waiting its turn when the viewer
   * leaves is dropped rather than landing on the computer afterwards (CuaHost.runNow), and the one
   * in flight is told it was cancelled.
   */
  private async act(tool: string, args: Record<string, unknown>): Promise<void> {
    const driver = this.driver

    if (!driver || this.handover.signal.aborted) return
    this.host ??= new CuaHost(SESSION, driver, () => {
      this.host = undefined
    })
    await this.host
      .run(
        {
          session: SESSION,
          turn: SESSION,
          tool,
          arguments: { scope: 'desktop', session: SESSION, ...args },
        },
        this.handover.signal,
        DECLINE,
      )
      // The viewer sees a refused event as a click that did nothing, and nothing else would say
      // why, so the computer it happened on says it. The next event still goes. An event the
      // handover's end cancelled is not a refusal and has nobody left to tell.
      .then((result) => {
        if (result.isError && !this.handover.signal.aborted)
          console.error(`The screen's ${tool}: ${JSON.stringify(result.content)}`)
      })
      .catch(() => null)
  }
}
