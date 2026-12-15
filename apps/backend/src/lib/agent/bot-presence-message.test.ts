import { describe, expect, test } from 'bun:test'

import { explainPresence, PRESENCE_LOCALES, presenceLocale } from './bot-presence-message'

import type { BotOfflineReason } from './bot-presence'

const REASONS: BotOfflineReason[] = [
  'computer_offline',
  'sign_in_required',
  'usage_limit',
  'runtime_deleted',
  'runtime_disabled',
  'owner_removed',
]
const offline = (reason: BotOfflineReason) => ({ state: 'offline' as const, reason })
const action = (reason: BotOfflineReason, owner: boolean) => {
  const explained = explainPresence(offline(reason), { owner, locale: 'en' })

  return explained.state === 'offline' ? explained.action : undefined
}

describe('an offline Bot explained to its viewer', () => {
  test('keeps its reason and reset for clients that word it themselves', () => {
    const resetsAt = '2999-01-01T00:00:00.000Z'

    expect(
      explainPresence(
        { state: 'offline', reason: 'usage_limit', resetsAt },
        { owner: true, locale: 'en' },
      ),
    ).toEqual({
      state: 'offline',
      reason: 'usage_limit',
      resetsAt,
      message: 'This Bot ran out of usage.',
      action: 'switch_runtime',
    })
  })

  test('its owner is offered the one fix that applies, anyone else none', () => {
    expect(REASONS.map((reason) => action(reason, true))).toEqual([
      'switch_runtime',
      'sign_in',
      'switch_runtime',
      'switch_runtime',
      'switch_runtime',
      'none',
    ])
    expect(REASONS.map((reason) => action(reason, false))).toEqual(REASONS.map(() => 'none'))
  })

  test('every reason reads as one sentence in every language', () => {
    for (const locale of PRESENCE_LOCALES) {
      for (const reason of REASONS) {
        const explained = explainPresence(offline(reason), { owner: false, locale })
        const message = explained.state === 'offline' ? explained.message : ''

        expect(message.trim().length).toBeGreaterThan(0)
        expect(message.match(/[.。](?:\s|$)/g)?.length ?? 0).toBeLessThanOrEqual(1)
      }
    }
  })

  test('online and busy stay as they are', () => {
    expect(explainPresence({ state: 'online' }, { owner: true, locale: 'ja' })).toEqual({
      state: 'online',
    })
    expect(explainPresence({ state: 'busy' }, { owner: false, locale: 'ja' })).toEqual({
      state: 'busy',
    })
  })
})

describe('the language of the explanation', () => {
  test('is the first supported one the request asks for', () => {
    expect(presenceLocale('zh-TW,zh;q=0.9,en;q=0.8')).toBe('zh-TW')
    expect(presenceLocale('zh-Hant-HK')).toBe('zh-TW')
    expect(presenceLocale('zh-Hans-CN')).toBe('zh-CN')
    expect(presenceLocale('de-DE,ja;q=0.5')).toBe('ja')
    expect(presenceLocale('en;q=0.2,fr;q=0.9')).toBe('fr')
    expect(presenceLocale('in-ID')).toBe('id')
  })

  test('is English when none is asked for or supported', () => {
    expect(presenceLocale(undefined)).toBe('en')
    expect(presenceLocale('')).toBe('en')
    expect(presenceLocale('*')).toBe('en')
    expect(presenceLocale('de-DE,ja;q=0')).toBe('en')
  })
})
