import { expect, test } from 'bun:test'

import { unavailableBotAvatar, unavailableBotAvatars } from './bot-avatar-availability'

const now = new Date('2026-12-20T00:00:00Z')

test('nothing is unavailable without rules', () => {
  expect(unavailableBotAvatars('team-a', now, {})).toEqual([])
  expect(unavailableBotAvatar('team-a', '30-christmas-napoleon')).toBeUndefined()
})

test('a window opens at `from` and closes at `until`', () => {
  const rules = {
    '30-christmas-napoleon': { from: '2026-12-01T00:00:00Z', until: '2027-01-07T00:00:00Z' },
  }

  expect(unavailableBotAvatars('team-a', now, rules)).toEqual([])
  expect(unavailableBotAvatars('team-a', new Date('2026-11-30T23:59:59Z'), rules)).toEqual([
    '30-christmas-napoleon',
  ])
  expect(unavailableBotAvatars('team-a', new Date('2027-01-07T00:00:00Z'), rules)).toEqual([
    '30-christmas-napoleon',
  ])
})

test('teams limit who may pick it, and every condition must hold', () => {
  const rules = {
    'winter-grove': { teams: ['team-a'], until: '2027-01-07T00:00:00Z' },
  }

  expect(unavailableBotAvatars('team-a', now, rules)).toEqual([])
  expect(unavailableBotAvatars('team-b', now, rules)).toEqual(['winter-grove'])
  expect(unavailableBotAvatars(undefined, now, rules)).toEqual(['winter-grove'])
  expect(unavailableBotAvatars('team-a', new Date('2027-02-01T00:00:00Z'), rules)).toEqual([
    'winter-grove',
  ])
})
