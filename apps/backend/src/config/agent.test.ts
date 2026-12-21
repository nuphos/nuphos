import { expect, test } from 'bun:test'

import { botAvatarAvailability } from './agent'

test('unset means no rules', () => {
  expect(botAvatarAvailability(undefined)).toEqual({})
})

test('reads rules for known faces and backgrounds', () => {
  const raw = JSON.stringify({
    '30-christmas-napoleon': { from: '2026-12-01T00:00:00Z', until: '2027-01-07T00:00:00+08:00' },
    'winter-grove': { teams: ['team-a'] },
  })

  expect(botAvatarAvailability(raw)).toEqual(JSON.parse(raw))
})

test('a typo or a bad rule stops the backend rather than doing nothing', () => {
  for (const raw of [
    '{"30-christmas-napolean":{}}',
    '{"winter-grove":{"teams":[]}}',
    '{"winter-grove":{"until":"next week"}}',
    '{"winter-grove":{"team":["a"]}}',
    '{"winter-grove":{"from":"2027-01-01T00:00:00Z","until":"2026-12-01T00:00:00Z"}}',
    '[]',
    '{not json',
  ])
    expect(() => botAvatarAvailability(raw)).toThrow('NUPHOS_BOT_AVATAR_AVAILABILITY')
})
