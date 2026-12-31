import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

mock.module('../components/agent/panel/HomeWidgets', () => ({
  HomeWidgets: ({
    onOpenConversation,
  }: {
    onOpenConversation: (id: string, title: string) => void
  }) => <button onClick={() => onOpenConversation('task-1', 'Fix the build')}>Open</button>,
}))
mock.module('./stats/StatsSubscriptions', () => ({ StatsSubscriptions: () => null }))

const { TeamHomeView } = await import('./TeamHomeView')
const { createRoot } = await import('react-dom/client')

test("a card's title is not passed on as the place to open the conversation at", async () => {
  const opened: unknown[][] = []
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)

  await act(async () =>
    root.render(
      <TeamHomeView
        teamId="team"
        refreshKey={0}
        isTeamAdmin={false}
        onOpenConversation={(...args: unknown[]) => void opened.push(args)}
        onOpenLink={() => {}}
        customBoards={null}
        customBoardOpen={false}
      />,
    ),
  )
  await act(async () => box.querySelector('button')?.click())

  assert.deepEqual(opened, [['task-1']])
  await act(async () => root.unmount())
})
