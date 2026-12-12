import assert from 'node:assert/strict'

import { afterEach, test } from 'bun:test'

import { postMenuItems } from './postMenu'

import type { AgentMessageReply } from '../../api'

const reply: AgentMessageReply = { id: 'm1', authorName: 'Ana', text: 'Look' }
const ignore = () => null
const keys = (items: ReturnType<typeof postMenuItems>) => items.map((item) => item.key)
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

afterEach(() => {
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

/** What choosing the menu's Copy item put on the clipboard, or the image marker it copied. */
function copiedBy(items: ReturnType<typeof postMenuItems>, copied: string[]) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (text: string) => void copied.push(text) },
  })
  const [first] = items

  assert.ok(first && 'onSelect' in first && first.key === 'copy')
  first.onSelect()

  return copied
}

test('a right-click on an image offers one Copy that copies the image, then Reply', () => {
  const copied: string[] = []
  const items = postMenuItems(
    { selection: 'part', text: 'whole', reply, copyImage: () => copied.push('image') },
    ignore,
  )

  assert.deepEqual(keys(items), ['copy', 'sep', 'reply'])
  assert.equal(items[0] && 'label' in items[0] ? items[0].label : '', 'Copy')
  assert.deepEqual(copiedBy(items, copied), ['image'])
})

test('with text selected in the post, the one Copy copies the selection', () => {
  const items = postMenuItems({ selection: 'part', text: 'whole', reply }, ignore)

  assert.deepEqual(keys(items), ['copy', 'sep', 'reply'])
  assert.deepEqual(copiedBy(items, []), ['part'])
})

test('with nothing selected, the one Copy copies the whole post', () => {
  const items = postMenuItems({ selection: '', text: 'whole', reply }, ignore)

  assert.deepEqual(keys(items), ['copy', 'sep', 'reply'])
  assert.deepEqual(copiedBy(items, []), ['whole'])
})

test('Copy appears only when there is something to copy, and Reply only when it can reply', () => {
  assert.deepEqual(keys(postMenuItems({ selection: '', text: '', reply }, ignore)), ['reply'])
  assert.deepEqual(keys(postMenuItems({ selection: '', text: 'whole', reply })), ['copy'])
  assert.deepEqual(keys(postMenuItems({ selection: '', text: '', copyImage: ignore })), ['copy'])
})
