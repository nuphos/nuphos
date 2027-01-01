import { EventEmitter } from 'node:events'

import { expect, test } from 'bun:test'

import { conversationChangesBody } from './conversation-changes'
import { teamChangeWatcher } from './team-change-watcher'

import type { BoardChange } from './board-changes'
import type { ChangedConversation } from './conversation-changes'
import type { ChangeStream } from 'mongodb'

test('a board cursor fault leaves chat events flowing on the team SSE', async () => {
  const cursor = Object.assign(new EventEmitter(), { close: () => Promise.resolve() })
  let opened = 0
  const subscribeBoards = teamChangeWatcher<{ teamId: string }, BoardChange>(
    () => {
      opened += 1

      return (opened === 1
        ? cursor
        : Object.assign(new EventEmitter(), {
            close: () => Promise.resolve(),
          })) as unknown as ChangeStream<{ teamId: string }>
    },
    'test.board_changes',
    () => {
      throw new Error('No board changes expected')
    },
  )
  let notifyChat: ((change: ChangedConversation) => void) | undefined
  const deps = {
    teamId: 'team',
    viewerId: 'viewer',
    subscribeBoards,
    subscribe: (_team: string, listener: (change: ChangedConversation) => void) => {
      notifyChat = listener

      return () => {
        notifyChat = undefined
      }
    },
    isMember: () => Promise.resolve(true),
    heartbeatMs: 60_000,
  }
  const reader = conversationChangesBody(deps).getReader()

  try {
    await reader.read()
    cursor.emit('error', new Error('Mongo cursor interrupted'))
    expect(opened).toBe(1)
    const other = conversationChangesBody({ ...deps, subscribe: undefined }).getReader()

    try {
      await other.read()
      expect(opened).toBe(1)
      notifyChat?.({ teamId: 'team', userId: 'viewer', sessionId: 'chat' })
      const chunk = await reader.read()

      expect(chunk.done).toBe(false)
      expect(new TextDecoder().decode(chunk.value)).toContain('"sessionId":"chat"')
      await Bun.sleep(1100)
      expect(opened).toBe(2)
    } finally {
      await other.cancel()
    }
  } finally {
    await reader.cancel()
  }
})

test('clients that leave at once share one cursor and never close it mid-open (#5577)', () => {
  let opened = 0
  let closed = 0
  const subscribe = teamChangeWatcher<{ teamId: string }, BoardChange>(
    () => {
      opened += 1

      return Object.assign(new EventEmitter(), {
        close: () => {
          closed += 1

          return Promise.resolve()
        },
      }) as unknown as ChangeStream<{ teamId: string }>
    },
    'test.changes',
    () => {},
  )

  for (let i = 0; i < 20; i++) subscribe('team', () => {})()
  expect({ opened, closed }).toEqual({ opened: 1, closed: 0 })
})
