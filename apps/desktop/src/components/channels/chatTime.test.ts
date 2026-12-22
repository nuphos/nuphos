import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  dateLabel,
  sentSinceOpening,
  startsNewDay,
  startsTimeGap,
  timeGapLabel,
} from './chatTime.ts'

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime()

test('a time shows above the first post, after 15 quiet minutes, and on a new day', () => {
  assert.equal(startsTimeGap(at(6, 13), undefined), true)
  assert.equal(startsTimeGap(at(6, 13, 15), at(6, 13)), false)
  assert.equal(startsTimeGap(at(6, 13, 16), at(6, 13)), true)
  assert.equal(startsTimeGap(at(7, 0, 1), at(6, 23, 59)), true)
  assert.equal(startsTimeGap(0, at(6, 13)), false)
  // A clock behind the previous post's is no new day.
  assert.equal(startsTimeGap(at(5, 23), at(6, 0, 1)), false)
})

test('the label reads like iMessage', () => {
  const now = at(6, 18)

  assert.match(timeGapLabel(at(6, 13, 5), now), /^Today /)
  assert.match(timeGapLabel(at(5, 9, 12), now), /^Yesterday /)
  // Weekdays and months follow the system locale; compare with the same formatter.
  const weekday = new Date(at(3, 9)).toLocaleDateString([], { weekday: 'long' })
  const month = new Date(2026, 9, 21).toLocaleDateString([], { month: 'short' })

  assert.ok(timeGapLabel(at(3, 9), now).startsWith(`${weekday} `))
  assert.ok(timeGapLabel(new Date(2026, 9, 21, 9).getTime(), now).includes(month))
})

test('opening a chat shows its posts at once; only posts sent after it spring in', () => {
  const openedAt = at(6, 13)

  // Cached when the chat opens, and the catch-up read that lands a moment later.
  assert.equal(sentSinceOpening(at(6, 12, 50), openedAt), false)
  assert.equal(sentSinceOpening(at(6, 12, 59), openedAt), false)
  // Posted while it is open.
  assert.equal(sentSinceOpening(at(6, 13, 1), openedAt), true)
})

test('a date shows above the first post and the first of each later day (#7293)', () => {
  assert.equal(startsNewDay(at(6, 13), undefined), true)
  assert.equal(startsNewDay(at(6, 23, 59), at(6, 0, 1)), false)
  assert.equal(startsNewDay(at(7, 0, 1), at(6, 23, 59)), true)
  assert.equal(startsNewDay(0, at(6, 13)), false)
  assert.equal(startsNewDay(at(5, 23), at(6, 0, 1)), false)
})

test('the date reads as a day, with the year only when it is not this one (#7293)', () => {
  const now = at(6, 18)
  const options = { weekday: 'short', month: 'short', day: 'numeric' } as const

  assert.equal(dateLabel(at(3, 9), now), new Date(at(3, 9)).toLocaleDateString([], options))
  const lastYear = new Date(2025, 11, 30, 9).getTime()

  assert.equal(
    dateLabel(lastYear, now),
    new Date(lastYear).toLocaleDateString([], { ...options, year: 'numeric' }),
  )
  // A date further back than a week reads the same in the transcript's time label.
  assert.ok(
    timeGapLabel(new Date(2026, 9, 21, 9).getTime(), now).startsWith(
      dateLabel(new Date(2026, 9, 21, 9).getTime(), now),
    ),
  )
})
