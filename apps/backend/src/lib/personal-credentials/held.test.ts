import { beforeEach, describe, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'

import { handOut } from './held'

type Update = [filter: unknown, update: unknown]

let updates: Update[]
let write: () => Promise<unknown>

useAgentDb({
  agentConversations: (() => ({
    updateOne: (...update: Update) => {
      updates.push(update)

      return write()
    },
  })) as never,
})

beforeEach(() => {
  updates = []
  write = () => Promise.resolve({ matchedCount: 1 })
})

describe('handOut', () => {
  const given = { account: 'key-1', token: 'secret' }

  test('adds the account to a conversation that has a record, and gives it', async () => {
    expect(await handOut('conv-1', given)).toBe(given)
    expect(updates).toEqual([
      [
        { sessionId: 'conv-1', personalHeld: { $exists: true } },
        { $addToSet: { 'personalHeld.accounts': 'key-1' } },
      ],
    ])
  })

  test('gives nothing before the write is done', async () => {
    let done = () => {}

    write = () =>
      new Promise<void>((resolve) => {
        done = resolve
      })
    let received: unknown
    const pending = handOut('conv-1', given).then((value) => {
      received = value
    })

    await Bun.sleep(1)
    expect(received).toBeUndefined()
    done()
    await pending
    expect(received).toBe(given)
  })

  test('gives nothing when the write fails', async () => {
    write = () => Promise.reject(new Error('write failed'))
    await expect(handOut('conv-1', given)).rejects.toThrow('write failed')
  })
})
