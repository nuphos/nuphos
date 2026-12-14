import {
  CronDayOfMonth,
  CronDayOfWeek,
  CronExpression,
  CronFieldCollection,
  CronHour,
  CronMinute,
  CronMonth,
  CronSecond,
} from 'cron-parser'

import { DAYS_IN_MONTH, parseV4Fields, uniqueNumbers } from './cron-v4-fields.ts'

import type { V4Fields } from './cron-v4-fields.ts'
import type {
  CronDate,
  CronExpressionOptions,
  DayOfMonthRange,
  DayOfWeekRange,
  HourRange,
  MonthRange,
  SixtyRange,
} from 'cron-parser'

export { parseV4Fields } from './cron-v4-fields.ts'

/*
 * cron-parser 5 iterating the fields cron-parser 4.9.0 parsed (see ./cron-v4-fields.ts).
 * Most day fields map onto cron-parser 5's own rules. The rest, such as `#` with `L`,
 * iterate every day and keep only the days 4.9.0 picked.
 */

function anyDayOfMonth(): CronDayOfMonth {
  const days = Array.from({ length: 31 }, (_, index) => index + 1) as DayOfMonthRange[]

  return new CronDayOfMonth(days, { rawValue: '*', wildcard: true })
}

function anyDayOfWeek(): CronDayOfWeek {
  return new CronDayOfWeek([0, 1, 2, 3, 4, 5, 6], { rawValue: '*', wildcard: true })
}

/** The weekday a 4.9.0 `<n>L` value means (`5L` is the last Friday), or NaN. */
function lastWeekday(value: string): number {
  return Number.parseInt(value.charAt(0), 10) % 7
}

type DayRule = {
  dayOfMonth: CronDayOfMonth
  dayOfWeek: CronDayOfWeek
}

/**
 * The day fields cron-parser 5 needs to pick the same days as 4.9.0, or null
 * when it cannot: then each candidate day is checked with {@link matchesV4Day}.
 *
 * 4.9.0 treats day of month as `*` when it holds at least as many values as the
 * month has days, and day of week as `*` when it holds 8 values (0-7). `#n`
 * narrows every day to the nth week of the month, not only weekday matches.
 */
function dayOfMonthField(days: DayOfMonthRange[], lastDay: boolean): CronDayOfMonth {
  if (lastDay) days.push('L')

  return new CronDayOfMonth(days, { rawValue: lastDay ? 'L' : '', wildcard: false })
}

function v5DayRule(fields: V4Fields): DayRule | null {
  const { dayOfMonth, dayOfWeek, nthDayOfWeek: nth } = fields
  const dayOfWeekIsAny = dayOfWeek.length === 8
  const dayOfMonthIsAny = dayOfMonth.length >= 31
  const monthDependent = !dayOfWeekIsAny && dayOfMonth.length >= 29 && !dayOfMonthIsAny
  const lastDay = dayOfMonth.some((day) => typeof day === 'string')
  const lastWeekdays = dayOfWeek.filter((day): day is string => typeof day === 'string')

  if (monthDependent || lastWeekdays.some((day) => Number.isNaN(lastWeekday(day)))) return null
  if (nth > 0 && (lastDay || lastWeekdays.length > 0)) return null
  const inNthWeek = (day: number) => nth === 0 || Math.ceil(day / 7) === nth
  const days = uniqueNumbers(dayOfMonth).filter(inNthWeek) as DayOfMonthRange[]
  const restrictedDays = days.length > 0 || lastDay
  const weekdays = [
    ...uniqueNumbers(dayOfWeek).filter((day) => day < 7),
    // cron-parser 5 rejects duplicates, which 4.9.0 accepted: `1L,1L` and `0L,7L`.
    ...new Set(lastWeekdays.map((day) => `${String(lastWeekday(day))}L`)),
  ] as DayOfWeekRange[]
  const lastOption = { rawValue: lastWeekdays.length > 0 ? 'L' : '', nthDayOfWeek: nth }

  if (dayOfWeekIsAny) {
    // Only day of month decides. With no day left in the nth week nothing matches,
    // and 4.9.0 only threw once it looked for the next run.
    return restrictedDays
      ? { dayOfMonth: dayOfMonthField(days, lastDay), dayOfWeek: anyDayOfWeek() }
      : null
  }
  const dayOfWeekField = new CronDayOfWeek(weekdays, { ...lastOption, wildcard: false })

  // Only day of week decides, also when no day of month is left in the nth week.
  const dayOfMonthRule =
    dayOfMonthIsAny || !restrictedDays ? anyDayOfMonth() : dayOfMonthField(days, lastDay)

  return { dayOfMonth: dayOfMonthRule, dayOfWeek: dayOfWeekField }
}

/** 4.9.0's day test, for the rare day fields cron-parser 5 cannot express. */
function matchesV4Day(fields: V4Fields, date: CronDate): boolean {
  const { dayOfMonth, dayOfWeek, nthDayOfWeek: nth } = fields
  const day = date.getDate()
  const weekday = date.getDay()
  const dayOfMonthMatch =
    dayOfMonth.includes(day) ||
    (dayOfMonth.some((value) => typeof value === 'string') && date.isLastDayOfMonth())
  const dayOfWeekMatch =
    dayOfWeek.includes(weekday) ||
    dayOfWeek.some((value) => {
      if (typeof value !== 'string') return false
      const target = lastWeekday(value)

      if (Number.isNaN(target))
        throw new Error(`Invalid last weekday of the month expression: ${value}`)

      return weekday === target && date.isLastWeekdayOfMonth()
    })
  const dayOfMonthIsAny = dayOfMonth.length >= (DAYS_IN_MONTH[date.getMonth()] ?? 31)
  const dayOfWeekIsAny = dayOfWeek.length === 8

  if (nth > 0 && Math.ceil(day / 7) !== nth) return false
  if (dayOfWeekIsAny) return dayOfMonthMatch
  if (dayOfMonthIsAny) return dayOfWeekMatch

  return dayOfMonthMatch || dayOfWeekMatch
}

/**
 * The `L` weekday with no digit 4.9.0 is bound to throw on, if any. 4.9.0 read
 * the `L` values on every day no numeric weekday matched, starting with the day
 * it started from, so it threw within a week. Throwing on the first run instead
 * drops the few runs it might have returned before that.
 */
function unreadableLastWeekday(dayOfWeek: V4Fields['dayOfWeek']): string | undefined {
  if (new Set(uniqueNumbers(dayOfWeek).map((day) => day % 7)).size === 7) return undefined

  return dayOfWeek.find(
    (day): day is string => typeof day === 'string' && Number.isNaN(lastWeekday(day)),
  )
}

/** How many days in a row 4.9.0 may skip before giving up, as its loop limit did. */
const MAX_SKIPPED_DAYS = 10_000

/** Iterates every day and keeps the fires on days 4.9.0 would pick. */
class V4DayFilteredExpression extends CronExpression {
  readonly #fields: V4Fields

  constructor(collection: CronFieldCollection, options: CronExpressionOptions, fields: V4Fields) {
    super(collection, options)
    this.#fields = fields
  }

  override next(): CronDate {
    return this.#find(
      () => super.next(),
      (date) => {
        date.setEndOfDay()
      },
    )
  }

  override prev(): CronDate {
    return this.#find(
      () => super.prev(),
      (date) => {
        date.setStartOfDay()
      },
    )
  }

  #find(step: () => CronDate, skipDay: (date: CronDate) => void): CronDate {
    const unreadable = unreadableLastWeekday(this.#fields.dayOfWeek)

    if (unreadable !== undefined)
      throw new Error(`Invalid last weekday of the month expression: ${unreadable}`)
    for (let skipped = 0; skipped < MAX_SKIPPED_DAYS; skipped++) {
      const date = step()

      if (matchesV4Day(this.#fields, date)) return date
      // Every fire on a skipped day is skipped too: continue from its edge.
      skipDay(date)
      this.reset(date)
    }
    throw new Error('Invalid expression, loop limit exceeded')
  }
}

/**
 * A cron-parser 5 expression that fires exactly when cron-parser 4.9.0 fired
 * for the same string, and throws where 4.9.0 could not parse it.
 */
export function parseV4CronExpression(
  expression: string,
  options: CronExpressionOptions = {},
): CronExpression {
  const fields = parseV4Fields(expression)
  const dayRule = v5DayRule(fields)
  const days = dayRule ?? { dayOfMonth: anyDayOfMonth(), dayOfWeek: anyDayOfWeek() }
  const collection = new CronFieldCollection({
    second: new CronSecond(uniqueNumbers(fields.second) as SixtyRange[]),
    minute: new CronMinute(uniqueNumbers(fields.minute) as SixtyRange[]),
    hour: new CronHour(uniqueNumbers(fields.hour) as HourRange[]),
    month: new CronMonth(uniqueNumbers(fields.month) as MonthRange[]),
    ...days,
  })

  return dayRule
    ? new CronExpression(collection, options)
    : new V4DayFilteredExpression(collection, options, fields)
}
