// The usage data setting applies to server-side analytics, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'
import { PostHog } from 'posthog-node'

import { config } from '@/config'
import { closeDb, connectDb } from '@/lib/db'
import { users } from '@/lib/identity/shared'
import { saveUsageData } from '@/lib/identity/usage-data'
import { capture, captureException, identify, setPersonOnce, shutdownPostHog } from '@/lib/posthog'

describe.skipIf(!process.env.TEST_MONGODB_URI)('usage data setting', () => {
  const userId = new ObjectId()
  const id = userId.toHexString()
  const sent: string[] = []
  const apiKey = config.posthog.apiKey
  let spies: { mockRestore: () => void }[] = []

  const sendAll = async () => {
    sent.length = 0
    capture('user_interaction', { distinctId: id })
    captureException(new Error('boom'), { source: 'test', distinctId: id })
    identify(id, { plan: 'free' })
    setPersonOnce(id, { plan: 'free' })
    await Bun.sleep(100)

    return sent.toSorted((a, b) => a.localeCompare(b))
  }
  const everything = ['capture', 'exception', 'identify', 'identify']

  beforeAll(async () => {
    await connectDb()
    config.posthog.apiKey = 'phc_test'
    spies = (
      [
        ['capture', 'capture'],
        ['identify', 'identify'],
        ['captureException', 'exception'],
      ] as const
    ).map(([method, name]) =>
      spyOn(PostHog.prototype, method).mockImplementation(() => {
        sent.push(name)
      }),
    )
  })
  beforeEach(async () => {
    await users().deleteMany({ _id: userId })
    await users().insertOne({ _id: userId, email: `${id}@example.com` } as never)
  })
  afterAll(async () => {
    spies.forEach((spy) => spy.mockRestore())
    await shutdownPostHog()
    config.posthog.apiKey = apiKey
    await users().deleteMany({ _id: userId })
    await closeDb()
  })

  test('sends nothing about an account while one of its installations has it off', async () => {
    expect(await sendAll()).toEqual(everything)

    await saveUsageData(id, { deviceId: 'phone', send: false })
    expect(await sendAll()).toEqual([])

    // Another installation left on does not undo it; turning the first one on again does.
    await saveUsageData(id, { deviceId: 'laptop', send: true })
    expect(await sendAll()).toEqual([])
    await saveUsageData(id, { deviceId: 'phone', send: true })
    expect(await sendAll()).toEqual(everything)
  })

  test('refuses a report without a device or a choice', async () => {
    await expect(saveUsageData(id, { send: false })).rejects.toThrow()
    await expect(saveUsageData(id, { deviceId: 'phone' })).rejects.toThrow()
  })
})
