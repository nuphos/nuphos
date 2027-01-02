import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { assertEntitled } from '@/lib/entitlements'

const realFetch = globalThis.fetch
const realUrl = config.entitlementsUrl
const refusal = { allowed: false, code: 'subscription_required', message: 'Subscribe first.' }
const refused = { status: 402, code: 'subscription_required', message: 'Subscribe first.' }
let asked: string[] = []
let logged: ReturnType<typeof spyOn>

function answer(reply: () => Promise<Response>) {
  globalThis.fetch = ((url: string) => {
    asked.push(url)

    return reply()
  }) as typeof fetch
}

beforeEach(() => {
  asked = []
  config.entitlementsUrl = 'http://entitlements.test'
  logged = spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  globalThis.fetch = realFetch
  config.entitlementsUrl = realUrl
  logged.mockRestore()
})

test('lets every team in, asking nothing, when no service is configured', async () => {
  config.entitlementsUrl = undefined
  answer(async () => Response.json(refusal))

  await assertEntitled('unconfigured', 'voice-input')
  expect(asked).toEqual([])
})

test('asks every time and passes a refusal on as a 402', async () => {
  answer(async () => Response.json(refusal))
  await expect(assertEntitled('asked', 'voice-input')).rejects.toMatchObject(refused)

  answer(async () => Response.json({ allowed: true }))
  await assertEntitled('asked', 'voice-input')
  expect(asked).toEqual(
    Array.from({ length: 2 }, () => 'http://entitlements.test/teams/asked/allowed/voice-input'),
  )
})

test.each([
  ['cannot be reached', () => Promise.reject(new TypeError('refused'))],
  ['fails', async () => Response.json({ error: 'internal_error' }, { status: 500 })],
  ['answers something else', async () => Response.json({ allowed: 'maybe' })],
])('keeps the last answer when the service %s, and lets a new team in', async (how, outage) => {
  answer(async () => Response.json(refusal))
  await expect(assertEntitled(`known ${how}`, 'voice-input')).rejects.toMatchObject(refused)

  answer(outage)
  await expect(assertEntitled(`known ${how}`, 'voice-input')).rejects.toMatchObject(refused)
  await assertEntitled(`new ${how}`, 'voice-input')
  expect(String(logged.mock.calls[0]?.[0])).toContain('entitlements.ask_failed')
})
