import { t } from '../../i18n/index.ts'

const GAP_MS = 15 * 60_000
const DAY_MS = 86_400_000

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)

/** As in iMessage: a post that starts a new day or follows a 15-minute pause gets a time above it. */
export function startsTimeGap(at: number, previous: number | undefined): boolean {
  if (!at) return false
  if (!previous) return true

  return at - previous > GAP_MS || startsNewDay(at, previous)
}

/** The first post, or one on a later day than the one before it. */
export function startsNewDay(at: number, previous: number | undefined): boolean {
  if (!at) return false
  if (!previous) return true

  return startOfDay(at) > startOfDay(previous)
}

const formats = new Map<string, Intl.DateTimeFormat>()

/** Kept for the next post, since making one takes longer than the rest of the post. */
function format(at: number, options: Intl.DateTimeFormatOptions): string {
  // The offset too: a format keeps the time zone it was made in, and a computer travels.
  const key = `${String(new Date().getTimezoneOffset())} ${JSON.stringify(options)}`
  const made = formats.get(key) ?? new Intl.DateTimeFormat([], options)

  formats.set(key, made)

  return made.format(at)
}

/** A day by its date, "Mon, Dec 15"; the year only when it is not this year. */
export function dateLabel(at: number, now = Date.now()): string {
  return format(at, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
  })
}

/** "Today 13:05", "Yesterday 09:12", the weekday within a week, otherwise the date. */
export function timeGapLabel(at: number, now = Date.now()): string {
  const time = format(at, { hour: '2-digit', minute: '2-digit' })
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS)

  if (days === 0) return t('Today {time}', { time })
  if (days === 1) return t('Yesterday {time}', { time })
  const day = days > 1 && days < 7 ? format(at, { weekday: 'long' }) : dateLabel(at, now)

  return `${day} ${time}`
}

/** The exact time, for a post's hover tooltip. */
export const exactTime = (at: number) =>
  at ? format(at, { dateStyle: 'full', timeStyle: 'short' }) : undefined

/**
 * Only a post sent after the chat opened springs in. Whatever the opening read
 * brings, even one that lands after a stale copy showed, was already there.
 */
export const sentSinceOpening = (at: number, openedAt: number) => at > openedAt
