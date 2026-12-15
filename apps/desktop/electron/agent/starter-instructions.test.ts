import assert from 'node:assert/strict'
import test from 'node:test'

import { starterInstructions } from './starter-instructions.ts'

const base = { locale: 'en', connectorNames: ['Linear'], template: 'TEMPLATE' }

test('a Bot on the free computer hears about the free computer and its trial', () => {
  const text = starterInstructions({ ...base, agentRuntime: 'opencode' })

  assert.match(text, /temporary free computer with free AI trial credit/)
  assert.match(text, /continue beyond the trial/)
  assert.match(text, /Connector interests: Linear\./)
  assert.match(text, /TEMPLATE/)
})

for (const agentRuntime of ['claude-code', 'codex']) {
  test(`a Bot on the user's own ${agentRuntime} hears nothing of a Box or a trial`, () => {
    const text = starterInstructions({ ...base, agentRuntime })

    assert.doesNotMatch(text, /\bBox\b|trial|credit/i)
    assert.match(text, /Connector interests: Linear\./)
    assert.match(text, /small read-only task/)
    assert.match(text, /TEMPLATE/)
  })
}

test('the language note follows the onboarding locale', () => {
  assert.match(starterInstructions({ ...base, locale: 'zh-TW', agentRuntime: 'codex' }), /繁體中文/)
  assert.match(
    starterInstructions({ ...base, locale: 'ja', agentRuntime: 'opencode' }),
    /The user selected Japanese/,
  )
})

test('any picked tool gets its own read-only first task, and a Google one its own account', () => {
  const text = starterInstructions({
    ...base,
    connectorNames: ['Gmail', 'GitHub'],
    agentRuntime: 'opencode',
  })

  assert.match(text, /Connector interests: Gmail, GitHub\./)
  assert.match(text, /open by offering to connect one of them/)
  assert.match(text, /Gmail: sum up their three most recent emails without sending anything/)
  assert.match(text, /GitHub: list up to three recent pull requests/)
  assert.match(text, /Gmail use their own Google account/)
  assert.doesNotMatch(text, /Linear/)
})

test('nothing picked offers a small task and no connector guidance', () => {
  const text = starterInstructions({ ...base, connectorNames: [], agentRuntime: 'opencode' })

  assert.match(text, /Connector interests: none selected\./)
  assert.match(text, /offer a small task first/)
  assert.doesNotMatch(text, /open by offering|Google account/)
})
