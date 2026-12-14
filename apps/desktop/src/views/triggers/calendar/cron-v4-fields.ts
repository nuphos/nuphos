/*
 * Schedules are stored as cron strings that cron-parser 4.9.0 accepted, and the
 * Trigger scheduler (BullMQ) still runs them with 4.9.0. cron-parser 5 reads some
 * of those strings differently: it rejects duplicate values (`0,7` for Sunday),
 * accepts `?` in every field, and decides "day of month or day of week" from the
 * text (`*`) instead of from how many values a field covers.
 *
 * So the fields are parsed here exactly as 4.9.0 parsed them, and cron-parser 5
 * only iterates the resulting values. The stored string is never rewritten.
 */

export type V4Value = number | string

type FieldSpec = {
  name: 'second' | 'minute' | 'hour' | 'dayOfMonth' | 'month' | 'dayOfWeek'
  min: number
  max: number
  /** Whether `L` values are kept as strings, as 4.9.0's `chars: ['L']` did. */
  lastChar: boolean
  validCharacters: RegExp
  aliases?: ReadonlyMap<string, number>
}

const STANDARD_CHARACTERS = /^[,*\d/-]+$/

const FIELDS: readonly FieldSpec[] = [
  { name: 'second', min: 0, max: 59, lastChar: false, validCharacters: STANDARD_CHARACTERS },
  { name: 'minute', min: 0, max: 59, lastChar: false, validCharacters: STANDARD_CHARACTERS },
  { name: 'hour', min: 0, max: 23, lastChar: false, validCharacters: STANDARD_CHARACTERS },
  { name: 'dayOfMonth', min: 1, max: 31, lastChar: true, validCharacters: /^[?,*\dL/-]+$/ },
  {
    name: 'month',
    min: 1,
    max: 12,
    lastChar: false,
    validCharacters: STANDARD_CHARACTERS,
    aliases: new Map(
      ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].map(
        (name, index) => [name, index + 1],
      ),
    ),
  },
  {
    name: 'dayOfWeek',
    min: 0,
    max: 7,
    lastChar: true,
    validCharacters: /^[?,*\dL#/-]+$/,
    aliases: new Map(
      ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((name, index) => [name, index]),
    ),
  },
]

const DEFAULTS = ['0', '*', '*', '*', '*', '*'] as const

const PREDEFINED: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@hourly': '0 * * * *',
}

/** 4.9.0's month lengths: February counts as 29 days. */
export const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const

function compareV4(a: V4Value, b: V4Value): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'number') return -1
  if (typeof b === 'number') return 1

  return a.localeCompare(b)
}

function rangeError(value: unknown, spec: FieldSpec): Error {
  return new Error(
    `Constraint error, got value ${String(value)} expected range ${String(spec.min)}-${String(spec.max)}`,
  )
}

/** What one list item parsed to: a single value 4.9.0 checks and wraps, or the values of a range. */
type ParsedAtom = { scalar: true; value: V4Value } | { scalar: false; values: number[] }

function rangeBounds(
  spec: FieldSpec,
  value: string,
  atoms: string[],
): { min: number; max: number } {
  const min = Number(atoms[0])
  const max = Number(atoms[1])

  if (Number.isNaN(min) || Number.isNaN(max) || min < spec.min || max > spec.max) {
    throw new Error(
      `Constraint error, got range ${value} expected range ${String(spec.min)}-${String(spec.max)}`,
    )
  }
  if (min > max) throw new Error(`Invalid range: ${value}`)

  return { min, max }
}

/** 4.9.0's parseRange: `a-b` with a step, a number, or a string kept as is. */
function parseRange(spec: FieldSpec, value: string, step: string | number): ParsedAtom {
  const atoms = value.split('-')

  if (atoms.length === 1)
    return { scalar: true, value: Number.isNaN(Number(value)) ? value : Number(value) }
  if (atoms[0] === '') {
    if (atoms[1] === '') throw new Error(`Invalid range: ${value}`)

    return { scalar: true, value: Number(value) }
  }
  const { min, max } = rangeBounds(spec, value, atoms)
  const interval = Number(step)

  if (Number.isNaN(interval) || interval <= 0)
    throw new Error(`Constraint error, cannot repeat at every ${String(step)} time.`)
  const values: number[] = []

  // 4.9.0 adds Sunday as 0 for a range ending in 7, before stepping through it.
  if (spec.name === 'dayOfWeek' && max % 7 === 0) values.push(0)
  let counter = interval

  for (let index = min; index <= max; index++) {
    if (!values.includes(index) && counter % interval === 0) {
      counter = 1
      values.push(index)
    } else {
      counter++
    }
  }

  return { scalar: false, values }
}

function parseRepeat(spec: FieldSpec, value: string): ParsedAtom {
  const atoms = value.split('/')

  if (atoms.length > 2) throw new Error(`Invalid repeat: ${value}`)
  if (atoms.length === 1) return parseRange(spec, value, 1)
  const [start = '', step = ''] = atoms

  return parseRange(
    spec,
    Number.isNaN(Number(start)) ? start : `${start}-${String(spec.max)}`,
    step,
  )
}

/** `L` values stay strings in the day fields, as 4.9.0's `chars: ['L']` kept them. */
function isLastValue(spec: FieldSpec, value: V4Value): boolean {
  return spec.lastChar && typeof value === 'string' && value.includes('L')
}

function checkedNumber(spec: FieldSpec, value: V4Value): number {
  const number = Number(value)

  if (Number.isNaN(number) || number < spec.min || number > spec.max) throw rangeError(value, spec)

  return spec.name === 'dayOfWeek' ? number % 7 : number
}

function checkedRange(spec: FieldSpec, values: number[]): number[] {
  const outside = values.find((value) => value < spec.min || value > spec.max)

  if (outside !== undefined) throw rangeError(outside, spec)

  return values
}

/** 4.9.0's _parseField, duplicates included: they decide whether a day field counts as `*`. */
function parseField(spec: FieldSpec, raw: string): V4Value[] {
  let value = raw
  const { aliases } = spec

  if (aliases) {
    value = value.replace(/[a-z]{3}/gi, (match) => {
      const alias = aliases.get(match.toLowerCase())

      if (alias === undefined) throw new Error(`Validation error, cannot resolve alias "${match}"`)

      return String(alias)
    })
  }
  if (!spec.validCharacters.test(value)) throw new Error(`Invalid characters, got value: ${value}`)
  const full = `${String(spec.min)}-${String(spec.max)}`

  if (value.includes('*')) value = value.replaceAll('*', full)
  else if (value.includes('?')) value = value.replaceAll('?', full)
  const atoms = value.split(',')

  if (atoms.some((atom) => atom.length === 0)) throw new Error('Invalid list value format')
  const values: V4Value[] = []

  for (const atom of atoms) {
    const result = parseRepeat(spec, atom)

    if (result.scalar)
      values.push(
        isLastValue(spec, result.value) ? result.value : checkedNumber(spec, result.value),
      )
    else values.push(...checkedRange(spec, result.values))
  }

  return values.sort(compareV4)
}

/** 4.9.0's `#` handling: `5#2` is the second Friday; it cannot be combined with `,`, `/` or `-`. */
function splitNthDay(value: string): { value: string; nth: number } {
  const atoms = value.split('#')

  if (atoms.length === 1) return { value, nth: 0 }
  const nth = Number(atoms.at(-1))

  if (/[,/-]/.test(value))
    throw new Error('Constraint error, invalid dayOfWeek `#` combined with `,`, `/` or `-`')
  if (atoms.length > 2 || Number.isNaN(nth) || nth < 1 || nth > 5) {
    throw new Error('Constraint error, invalid dayOfWeek occurrence number (#)')
  }

  return { value: atoms[0] ?? '', nth }
}

export type V4Fields = {
  second: V4Value[]
  minute: V4Value[]
  hour: V4Value[]
  dayOfMonth: V4Value[]
  month: V4Value[]
  dayOfWeek: V4Value[]
  /** The `#` occurrence (1-5), or 0. */
  nthDayOfWeek: number
}

/** Parse `expression` as cron-parser 4.9.0 did; throws wherever 4.9.0's parse threw. */
export function parseV4Fields(expression: string): V4Fields {
  const text = PREDEFINED[expression] ?? expression
  const atoms = text.trim().split(/\s+/)

  if (atoms.length > 6) throw new Error('Invalid cron expression')
  const start = FIELDS.length - atoms.length
  let nthDayOfWeek = 0
  const parsed = FIELDS.map((spec, index) => {
    const value = index < start ? undefined : atoms[index - start]

    if (!value) return parseField(spec, DEFAULTS[index] ?? '*')
    if (spec.name !== 'dayOfWeek') return parseField(spec, value)
    const nthDay = splitNthDay(value)

    nthDayOfWeek = nthDay.nth

    return parseField(spec, nthDay.value)
  })
  const [second = [], minute = [], hour = [], dayOfMonth = [], month = [], dayOfWeek = []] = parsed

  return {
    second,
    minute,
    hour,
    dayOfMonth: clampDaysToMonth(dayOfMonth, month),
    month,
    dayOfWeek,
    nthDayOfWeek,
  }
}

/** 4.9.0's _handleMaxDaysInMonth: with one month, drop the days it does not have. */
function clampDaysToMonth(dayOfMonth: V4Value[], month: V4Value[]): V4Value[] {
  if (month.length !== 1) return dayOfMonth
  const daysInMonth = DAYS_IN_MONTH[Number(month[0]) - 1] ?? 31

  if (typeof dayOfMonth[0] === 'number' && dayOfMonth[0] > daysInMonth) {
    throw new Error('Invalid explicit day of month definition')
  }

  return dayOfMonth.filter((day) => day === 'L' || (typeof day === 'number' && day <= daysInMonth))
}

export function uniqueNumbers(values: V4Value[]): number[] {
  return [...new Set(values.filter((value): value is number => typeof value === 'number'))]
}
