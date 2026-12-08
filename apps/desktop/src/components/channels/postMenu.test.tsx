import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { postMenuItems } from './postMenu'

import type { AgentMessageReply } from '../../api'

const reply: AgentMessageReply = { id: 'm1', authorName: 'Ana', text: 'Look' }
const ignore = () => null
const keys = (items: ReturnType<typeof postMenuItems>) => items.map((item) => item.key)

test('a right-click on an image offers Copy image first, then the separator and Reply', () => {
  const copied: string[] = []
  const items = postMenuItems(
    { selection: '', text: '', reply, copyImage: () => copied.push('image') },
    ignore,
  )

  assert.deepEqual(keys(items), ['copy-image', 'sep', 'reply'])
  const [first] = items

  assert.ok(first && 'onSelect' in first)
  first.onSelect()
  assert.deepEqual(copied, ['image'])
})

test("Copy image comes ahead of the post's text copies", () => {
  const items = postMenuItems(
    { selection: 'part', text: 'whole', reply, copyImage: ignore },
    ignore,
  )

  assert.deepEqual(keys(items), ['copy-image', 'copy-selection', 'copy-message', 'sep', 'reply'])
})

test('without an image under the pointer there is no Copy image', () => {
  assert.deepEqual(keys(postMenuItems({ selection: '', text: 'whole', reply }, ignore)), [
    'copy-message',
    'sep',
    'reply',
  ])
  assert.deepEqual(keys(postMenuItems({ selection: '', text: '', copyImage: ignore })), [
    'copy-image',
  ])
})
