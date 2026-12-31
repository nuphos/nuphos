import assert from 'node:assert/strict'
import test from 'node:test'

import { createTeamBoardHost, TEAM_BOARD_WRITES_PER_MINUTE } from './teamBoardHost.ts'

import type { TeamBoardItemsApi } from './teamBoardHost.ts'

const wake = () => Promise.reject(new Error('No wake in this test'))

function fakeApi() {
  const calls: unknown[][] = []
  const item = { id: 'i1', version: 1, data: { done: false } }
  const api: TeamBoardItemsApi = {
    teamBoardItems: async (...args) => {
      calls.push(['items', ...args])

      return [item]
    },
    teamBoardItemCreate: async (...args) => {
      calls.push(['create', ...args])

      return item
    },
    teamBoardItemUpdate: async (...args) => {
      calls.push(['update', ...args])

      return item
    },
    teamBoardItemDelete: async (...args) => {
      calls.push(['delete', ...args])
    },
  }

  return { api, calls }
}

test('calls reach only the host board', async () => {
  const { api, calls } = fakeApi()
  const handle = createTeamBoardHost({ teamId: 't', boardId: 'b', api, wake })

  await handle({ id: 1, op: 'update', args: ['i1', 1, { done: true }] })
  await handle({ id: 2, op: 'remove', args: ['i1', 2] })
  assert.deepEqual(calls, [
    ['update', 't', 'b', 'i1', 1, { done: true }],
    ['delete', 't', 'b', 'i1', 2],
  ])
})

test('get finds one item, and a missing one is not_found', async () => {
  const handle = createTeamBoardHost({ teamId: 't', boardId: 'b', api: fakeApi().api, wake })

  assert.deepEqual(await handle({ id: 1, op: 'get', args: ['i1'] }), {
    type: 'result',
    id: 1,
    ok: true,
    value: { id: 'i1', version: 1, data: { done: false } },
  })
  const missing = await handle({ id: 2, op: 'get', args: ['nope'] })

  assert.equal(missing.ok, false)
  assert.equal(!missing.ok && missing.error.code, 'not_found')
})

test('malformed writes are refused before the API', async () => {
  const { api, calls } = fakeApi()
  const handle = createTeamBoardHost({ teamId: 't', boardId: 'b', api, wake })

  for (const args of [[[1, 2]], ['x']] as unknown[][]) {
    const reply = await handle({ id: 1, op: 'create', args })

    assert.equal(!reply.ok && reply.error.code, 'invalid_request')
  }
  const reply = await handle({ id: 2, op: 'update', args: ['i1', 0, {}] })

  assert.equal(!reply.ok && reply.error.code, 'invalid_request')
  assert.deepEqual(calls, [])
})

test('writes are limited per minute', async () => {
  let clock = 0
  const handle = createTeamBoardHost({
    teamId: 't',
    boardId: 'b',
    api: fakeApi().api,
    wake,
    now: () => clock,
  })
  const create = () => handle({ id: 1, op: 'create', args: [{}] })

  for (let i = 0; i < TEAM_BOARD_WRITES_PER_MINUTE; i += 1) assert.equal((await create()).ok, true)
  const limited = await create()

  assert.equal(!limited.ok && limited.error.code, 'rate_limited')
  clock = 60_001
  assert.equal((await create()).ok, true)
})

test('an API error keeps its code for the page', async () => {
  const api = {
    ...fakeApi().api,
    teamBoardItemUpdate: async () => {
      throw new Error(
        `x __ATLAS_API_ERROR__${JSON.stringify({ code: 'board_item_conflict', message: 'stale' })}`,
      )
    },
  }
  const handle = createTeamBoardHost({ teamId: 't', boardId: 'b', api, wake })
  const reply = await handle({ id: 9, op: 'update', args: ['i1', 1, {}] })

  assert.deepEqual(reply, {
    type: 'result',
    id: 9,
    ok: false,
    error: { code: 'board_item_conflict', message: 'stale' },
  })
})

test('item ids that cannot stay on their route are rejected before any API call', async () => {
  const { api, calls } = fakeApi()
  const handle = createTeamBoardHost({ teamId: 't', boardId: 'b', api, wake })
  const rejected = [
    '../members',
    '..',
    '.',
    'a/b',
    'a\\b',
    'x?y=1',
    'x#y',
    '%2e%2e',
    '%2E%2E%2Fmembers',
    'a%2fb',
    'a b',
    '',
    'a'.repeat(129),
  ]

  for (const [idx, id] of rejected.entries()) {
    const updated = await handle({ id: 10 + idx, op: 'update', args: [id, 1, {}] })
    const removed = await handle({ id: 50 + idx, op: 'remove', args: [id, 1] })

    assert.equal(updated.ok, false, `update(${id})`)
    assert.equal(!updated.ok && updated.error.code, 'invalid_request', `update(${id})`)
    assert.equal(removed.ok, false, `remove(${id})`)
    assert.equal(!removed.ok && removed.error.code, 'invalid_request', `remove(${id})`)
  }
  assert.deepEqual(calls, [])

  const ok = await handle({ id: 99, op: 'update', args: ['64f0c1_a-9', 1, {}] })

  assert.equal(ok.ok, true)
  assert.equal(calls.length, 1)
})
