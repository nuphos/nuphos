import assert from 'node:assert/strict'
import test from 'node:test'

import { prTests, SMOKE } from './ios-ui-pr-tests.mjs'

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
