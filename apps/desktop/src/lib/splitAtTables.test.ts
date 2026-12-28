import assert from 'node:assert/strict'
import test from 'node:test'

import { splitAtTables } from './splitAtTables.ts'

const TABLE = '| Service | p95 |\n| --- | ---: |\n| search | 412 |'

test('a table is cut out of the prose around it', () => {
  assert.deepEqual(splitAtTables(`Before.\n\n${TABLE}\n\nAfter.`), [
    { table: false, text: 'Before.' },
    { table: true, text: TABLE },
    { table: false, text: 'After.' },
  ])
})

test('a message without a table stays whole', () => {
  const text = 'a | b\n\n```\n| x |\n| - |\n```'

  assert.deepEqual(splitAtTables(text), [{ table: false, text }])
})

test('reference definitions keep the message whole', () => {
  const text = `See [the run][r].\n\n${TABLE}\n\n[r]: https://example.com`

  assert.deepEqual(splitAtTables(text), [{ table: false, text }])
})

test('several tables keep their order, escaped pipes included', () => {
  const piped = '| Query | Hits |\n| --- | --- |\n| a \\| b | 3 |'

  assert.deepEqual(splitAtTables(`${TABLE}\n\nThen.\n\n${piped}`), [
    { table: true, text: TABLE },
    { table: false, text: 'Then.' },
    { table: true, text: piped },
  ])
})

test('indented code and mismatched columns are not tables', () => {
  for (const text of ['    | a | b |\n    | - | - |', 'a | b\n---|---|---'])
    assert.deepEqual(splitAtTables(text), [{ table: false, text }])
})
