import { createHash } from 'node:crypto'

import { parseV4CronExpression, parseV4Fields } from './cron-v4'

/** Existing schedules default to UTC, whatever the host's zone. */
export const CRON_TIME_ZONE = 'UTC'

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone }).format()

    return true
  } catch {
    return false
  }
}

/**
 * Read with cron-parser 4.9.0's rules, which the BullMQ scheduler still fires schedules with,
 * so previews and missed-run checks match the real fires. See ./cron-v4.ts.
 */
export function parseUtcCron(expression: string, currentDate?: Date, timeZone = CRON_TIME_ZONE) {
  return parseV4CronExpression(expression, {
    tz: timeZone,
    ...(currentDate ? { currentDate } : {}),
  })
}

/**
 * The 5-field schedule with a leading seconds field from 0 to 50, the same for the same id.
 * Triggers due in one minute then start spread over it, not all at its first instant.
 */
export function spreadWithinMinute(id: string, expression: string): string {
  const second = createHash('sha256').update(id).digest().readUInt32BE(0) % 51

  return `${String(second)} ${expression.trim()}`
}

/**
 * Classic 5-field form only: cron-parser also accepts a leading seconds field. Accepts exactly
 * what cron-parser 4.9.0 accepted, the version the BullMQ scheduler fires Triggers with. So
 * `0 0 * * 0,7` stays valid, while `?` outside the day fields and hashed `H` values stay invalid.
 */
export function isValidCronExpression(expression: string): boolean {
  const trimmed = expression.trim()

  if (trimmed.split(/\s+/).length !== 5) return false
  try {
    parseV4Fields(trimmed)

    return true
  } catch {
    return false
  }
}

export function nextCronRun(expression: string, after: Date): Date {
  return parseUtcCron(expression, after).next().toDate()
}

export function nextCronRuns(expression: string, count = 3, timeZone = CRON_TIME_ZONE): string[] {
  try {
    const interval = parseUtcCron(expression, undefined, timeZone)

    return Array.from({ length: count }, () => interval.next().toDate().toISOString())
  } catch {
    return []
  }
}
