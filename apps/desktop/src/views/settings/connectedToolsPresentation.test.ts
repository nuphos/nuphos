import assert from 'node:assert/strict'
import { test } from 'node:test'

import { connectedToolRows } from './connectedToolsPresentation.ts'

import type { ConnectedTool } from '../../types/team.ts'

const year = new Date().getFullYear()
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const DAY = 24 * 60
const tool = (id: string, fields: Partial<ConnectedTool> = {}): ConnectedTool => ({
  id,
  name: 'Codex',
  host: null,
  local: true,
  connectedAt: new Date(year, 0, 3, 9, 12).toISOString(),
  lastUsedAt: ago(125),
  ...fields,
})

test('a row says where the tool signs in from, when it connected and when it was used', () => {
  assert.deepEqual(connectedToolRows([tool('a')]), [
    {
      id: 'a',
      name: 'Codex',
      place: 'Runs on a computer',
      connected: 'Jan 3',
      lastUsed: '2 hours ago',
    },
  ])
  assert.equal(
    connectedToolRows([tool('a', { local: false, host: 'claude.example' })])[0]!.place,
    'claude.example',
  )
})

test('what is not known is left out rather than guessed', () => {
  const [row] = connectedToolRows([tool('a', { name: null, local: false, connectedAt: null })])

  assert.deepEqual([row!.name, row!.place, row!.connected], ['Unnamed tool', null, null])
})

test('the most recently used comes first', () => {
  const rows = connectedToolRows([
    tool('old', { lastUsedAt: ago(3 * DAY) }),
    tool('new', { lastUsedAt: ago(5) }),
  ])

  assert.deepEqual(
    rows.map((row) => row.id),
    ['new', 'old'],
  )
})

test('an earlier year is written out', () => {
  const connectedAt = new Date(year - 1, 10, 2, 12).toISOString()

  assert.equal(connectedToolRows([tool('a', { connectedAt })])[0]!.connected, `Nov 2, ${year - 1}`)
})

test('the same name on the same day also shows the time; another name does not', () => {
  const rows = connectedToolRows([
    tool('a', { lastUsedAt: ago(5) }),
    tool('b', { lastUsedAt: ago(125), connectedAt: new Date(year, 0, 3, 16, 40).toISOString() }),
    tool('c', { lastUsedAt: ago(3 * DAY), name: 'Claude' }),
  ])

  // Newer ICU puts a narrow no-break space before AM and PM.
  assert.deepEqual(
    rows.map((row) => row.connected?.replace(/\s/g, ' ')),
    ['Jan 3, 9:12 AM', 'Jan 3, 4:40 PM', 'Jan 3'],
  )
})

test('rows that would still read the same show exactly when each was used', () => {
  const used = [new Date(year - 2, 4, 1, 8, 5), new Date(year - 2, 4, 1, 8, 30)]
  const rows = connectedToolRows(
    used.map((at, i) => tool(String(i), { connectedAt: null, lastUsedAt: at.toISOString() })),
  )

  assert.deepEqual(
    rows.map((row) => row.lastUsed.replace(/\s/g, ' ')),
    [`May 1, ${year - 2}, 8:30 AM`, `May 1, ${year - 2}, 8:05 AM`],
  )
})
