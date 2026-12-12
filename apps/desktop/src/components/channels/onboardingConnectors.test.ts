import assert from 'node:assert/strict'
import test from 'node:test'

import { onboardingConnectorNames, tryPrompt } from './onboardingConnectors.ts'

test('Gmail and the Google file tools can be connected from the first chat', () => {
  for (const name of [
    'Gmail',
    'Google Drive',
    'Google Calendar',
    'Google Sheets',
    'Google Docs',
    'Google Slides',
  ]) {
    assert.ok((onboardingConnectorNames as readonly string[]).includes(name), name)
  }
})

test('every tool tries its own read-only task in the onboarding language', () => {
  assert.equal(
    tryPrompt('Gmail', 'en'),
    'Gmail is connected. Please sum up my three most recent emails without sending anything, and reply in English.',
  )
  assert.equal(
    tryPrompt('Linear', 'zh-TW'),
    'Linear 已連接。請列出我手上最多三筆待辦事項，用繁體中文說明。',
  )
  assert.match(tryPrompt('Google Calendar', 'ja'), /next three events.*reply in Japanese/)
  assert.match(tryPrompt('Google Sheets', 'en'), /link to a spreadsheet.*reply in English/)
  for (const name of onboardingConnectorNames) assert.ok(tryPrompt(name, 'en').startsWith(name))
})
