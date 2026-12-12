import { readLocalStorage, writeLocalStorage } from '../../../app/localStorage.ts'

/**
 * A warning the person has put away. It is about their own computer and only they can act on
 * it, so Dismiss quiets it rather than hides it: it comes back when the day is up, or sooner
 * once its reading has climbed `worseBy` points past what they dismissed.
 */
export type NoticeSnooze = { until: number; percent: number }

/** How long Dismiss quiets a computer's warning. */
const SNOOZE_MS = 24 * 60 * 60 * 1000

function valid(value: unknown): value is NoticeSnooze {
  if (!value || typeof value !== 'object') return false
  const { until, percent } = value as Partial<NoticeSnooze>

  return (
    typeof until === 'number' &&
    Number.isFinite(until) &&
    typeof percent === 'number' &&
    Number.isFinite(percent)
  )
}

/** What Dismiss records for this reading. */
const dismissal = (percent: number, now: number): NoticeSnooze => ({
  until: now + SNOOZE_MS,
  percent,
})

/** One kind of warning's dismissals, per computer, kept in `key` across windows and restarts. */
export function noticeSnooze(key: string, worseBy: number) {
  let revision = 0
  const listeners = new Set<() => void>()

  /** Whether a dismissal still covers this reading. */
  const covers = (snooze: NoticeSnooze | undefined, percent: number, now: number): boolean =>
    Boolean(snooze && now < snooze.until && percent < snooze.percent + worseBy)

  /** Read the shared store each time so other windows cannot leave a stale cache. */
  function all(): Record<string, NoticeSnooze> {
    const kept: Record<string, NoticeSnooze> = {}

    try {
      const raw = readLocalStorage(key)
      const stored: unknown = raw ? JSON.parse(raw) : null

      if (stored && typeof stored === 'object')
        for (const [deviceId, snooze] of Object.entries(stored))
          if (valid(snooze)) kept[deviceId] = snooze
    } catch {
      // A warning is not worth failing a render over: an unreadable store is no snooze.
    }

    return kept
  }

  return {
    covers,
    dismissal,
    /** Whether this computer's warning is still put away at this reading. */
    snoozed: (deviceId: string, percent: number, now = Date.now()) =>
      covers(all()[deviceId], percent, now),
    /** Puts this computer's warning away, in every chat and across restarts. */
    dismiss: (deviceId: string, percent: number, now = Date.now()) => {
      revision += 1
      writeLocalStorage(key, JSON.stringify({ ...all(), [deviceId]: dismissal(percent, now) }))
      for (const listener of listeners) listener()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      const onStorage = (event: StorageEvent) => {
        if (event.key !== key && event.key !== null) return
        revision += 1
        listener()
      }

      if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)

      return () => {
        listeners.delete(listener)
        if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
      }
    },
    revision: () => revision,
  }
}
