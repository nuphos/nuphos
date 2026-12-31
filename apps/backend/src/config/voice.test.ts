import { afterEach, expect, test } from 'bun:test'

import { voiceConfig } from './voice'

const keys = ['GEMINI_API_KEY', 'GEMINI_LIVE_MODEL'] as const
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of keys) {
    const value = previous[key]

    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

test('live calls default to gemini-3.8-live, which Google accepts', () => {
  process.env.GEMINI_API_KEY = 'key'
  delete process.env.GEMINI_LIVE_MODEL
  expect(voiceConfig().live?.model).toBe('gemini-3.8-live')
})

test('GEMINI_LIVE_MODEL overrides the default', () => {
  process.env.GEMINI_API_KEY = 'key'
  process.env.GEMINI_LIVE_MODEL = ' gemini-custom-live '
  expect(voiceConfig().live?.model).toBe('gemini-custom-live')
})
