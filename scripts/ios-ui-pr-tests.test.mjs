import assert from 'node:assert/strict'
import test from 'node:test'

import { otherParts, prTests, SMOKE } from './ios-ui-pr-tests.mjs'

const only = (suite) => `nuphos-iosUITests/${suite}`

test('a pull request that changes no UI test runs only the smoke suites', () => {
  assert.deepEqual(
    prTests(['apps/ios/nuphos-ios/Views/Home/HomeView.swift'], () => true),
    SMOKE.map(only),
  )
})

test('a pull request also runs each UI test file it adds or changes that is still there', () => {
  const files = [
    'apps/ios/UITests/BotHeaderUITests.swift',
    'apps/ios/UITests/RemovedUITests.swift',
    'apps/ios/UITests/ChannelOpenUITests.swift',
    'apps/ios/tests/fixtures/agents.json',
  ]
  const kept = (file) => file !== 'apps/ios/UITests/RemovedUITests.swift'

  assert.deepEqual(prTests(files, kept), [...SMOKE, 'BotHeaderUITests'].map(only))
})

test('each suite of a full run is left to exactly one part, and the parts are balanced', () => {
  const suites = [
    ['A', 5],
    ['B', 3],
    ['C', 3],
    ['D', 1],
  ]
  const runs = [1, 2].map((part) => {
    const skipped = otherParts(suites, part, 2)

    return suites.filter(([suite]) => !skipped.includes(only(suite)))
  })

  assert.deepEqual(
    runs.map((run) => run.map(([suite]) => suite)),
    [
      ['A', 'D'],
      ['B', 'C'],
    ],
  )
})
