import assert from 'node:assert/strict'
import { test } from 'node:test'

import { countUnreadTasks } from './unread-task-count.ts'

import type { Section } from './types'

const task = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  label: key,
  enabled: true,
  task: true,
  ...extra,
})

const count = (items: ReturnType<typeof task>[]) =>
  countUnreadTasks([{ title: 'Tasks', items }] as Section[])

test('opening an unread task immediately removes its contribution even if attention remains', () => {
  assert.equal(count([task('a', { unread: true, taskState: 'attention' })]), 1)
  assert.equal(count([task('a', { unread: false, taskState: 'attention' })]), 0)
})

test('counts unread tasks while excluding Bot rows and questions counted in Inbox', () => {
  assert.equal(
    count([
      task('unread', { unread: true, taskState: 'working' }),
      task('question', { unread: true, dot: 'waiting' }),
      task('bot', { unread: true, bot: true }),
      task('read', { unread: false }),
    ]),
    1,
  )
})
