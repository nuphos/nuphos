import { t } from '../i18n/index.ts'

// Keeps a desktop view connected. A dropped connection reconnects with backoff;
// only the backend refusing the desktop (no access, a computer that cannot open
// its screen) stops the loop, and so does a desktop that cannot be reached at
// all after a few tries, so a refusal the transport cannot name still ends
// rather than spins. A desktop that was shown and is then not found is not
// refused: its computer may be coming back, so that counts as a failed try.

export type DesktopStop = 'denied' | 'offline' | 'unreachable'

export type DesktopPhase =
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'reconnecting' }
  | { kind: 'stopped'; reason: DesktopStop; message: string }

/**
 * What the backend's answer instead of a desktop means for the person, or undefined
 * when trying again may help (a token to renew, a server error, no answer at all).
 * `reason` is the computer's own, which an older backend does not pass on.
 */
export function refusalMessage(status: number | undefined, reason?: string): string | undefined {
  if (status === 403 || status === 404) return t('This desktop isn’t available to you right now.')
  if (status === 409)
    return (
      reason ??
      t(
        'The computer couldn’t open its screen. Check that it’s online, and on a Mac that Nuphos has Screen Recording and Accessibility.',
      )
    )
}

/**
 * Connects; reports the connection opening and closing, with the status the backend
 * answered when it refused and the reason, and returns how to drop it.
 */
export type DesktopAttach = (events: {
  opened: () => void
  closed: (refused?: number, reason?: string) => void
}) => () => void

type Timers = {
  set: (run: () => void, ms: number) => unknown
  clear: (timer: unknown) => void
  now: () => number
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
}

/** 1 s, 2 s, 4 s … up to 15 s. */
export const reconnectDelay = (failures: number) => Math.min(15_000, 1000 * 2 ** failures)
/** A connection that lasted this long proves the desktop is reachable again. */
const STABLE_MS = 10_000
const MAX_FAILURES = 6

export function keepDesktopConnected({
  attach,
  onPhase,
  timers = realTimers,
}: {
  attach: DesktopAttach
  onPhase: (phase: DesktopPhase) => void
  timers?: Timers
}): { stop: () => void; restart: () => void } {
  let generation = 0
  let failures = 0
  /** Set once a connection opened since the last (re)start. */
  let shown = false
  let detach: (() => void) | undefined
  let timer: unknown

  const halt = () => {
    generation++
    timers.clear(timer)
    detach?.()
    detach = undefined
  }
  const retry = (run: number) => {
    if (run !== generation) return
    if (failures >= MAX_FAILURES) {
      onPhase({
        kind: 'stopped',
        reason: 'unreachable',
        message: t('Could not reach the desktop.'),
      })

      return
    }
    onPhase({ kind: 'reconnecting' })
    timer = timers.set(() => connect(run), reconnectDelay(failures))
    failures++
  }
  const connect = (run: number) => {
    let openedAt: number | undefined
    let closed = false
    let dropped = false
    const drop = () => {
      if (dropped) return
      dropped = true
      undo()
    }
    const undo = attach({
      opened: () => {
        if (run !== generation || closed) return
        openedAt = timers.now()
        shown = true
        onPhase({ kind: 'connected' })
      },
      closed: (refused, reason) => {
        if (run !== generation || closed) return
        closed = true
        // Torn down off this call stack: the view may still be dispatching the close.
        queueMicrotask(drop)
        // The backend forgets a computer while its tunnel is down, so a desktop that was
        // shown answers 404 until the computer is back.
        const message = shown && refused === 404 ? undefined : refusalMessage(refused, reason)

        if (message) {
          onPhase({ kind: 'stopped', reason: 'denied', message })

          return
        }
        if (openedAt !== undefined && timers.now() - openedAt >= STABLE_MS) failures = 0
        retry(run)
      },
    })

    detach = drop
  }
  const restart = () => {
    halt()
    failures = 0
    shown = false
    onPhase({ kind: 'connecting' })
    connect(generation)
  }

  restart()

  return { stop: halt, restart }
}
