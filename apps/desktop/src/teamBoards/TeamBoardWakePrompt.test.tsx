import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, useEffect } from 'react'

import type { TeamBoardWakeInput, TeamBoardWakeReceipt } from '../api/team-board-types'
import type { TeamBoardWakeAsk } from './teamBoardWake'

const sends: TeamBoardWakeInput[] = []
let status: TeamBoardWakeReceipt['status'] = 'queued'
let failSend = false

mock.module('../api', () => ({
  api: {
    teamBoardWakeTarget: async () => ({ botId: 'bot-1', botName: 'Planner' }),
    teamBoardItems: async () => [{ id: 'i1', version: 1, data: { title: 'Book the venue' } }],
    teamBoardWake: async (_team: string, _board: string, input: TeamBoardWakeInput) => {
      sends.push(input)
      if (failSend) throw new Error('offline')

      return { requestId: input.requestId, status: 'queued' }
    },
    teamBoardWakeStatus: async (_team: string, _board: string, requestId: string) => ({
      requestId,
      status,
    }),
  },
}))

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { TeamBoardWakeDialog, TeamBoardWakeStatus } = await import('./TeamBoardWakePrompt')
const { useTeamBoardWake } = await import('./useTeamBoardWake')

let ask: (wake: TeamBoardWakeAsk) => Promise<TeamBoardWakeReceipt>
let root: ReturnType<typeof createRoot>
let client: QueryClient

function Harness({ canEdit }: { canEdit: boolean }) {
  const wake = useTeamBoardWake('team', 'board', canEdit)

  useEffect(() => {
    ask = wake.ask
  })

  return (
    <QueryClientProvider client={client}>
      {wake.sent && (
        <TeamBoardWakeStatus
          teamId="team"
          boardId="board"
          sent={wake.sent}
          onDismiss={wake.dismissSent}
        />
      )}
      <TeamBoardWakeDialog {...wake} />
    </QueryClientProvider>
  )
}

const settle = (ms = 20) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))
const button = (label: string) => {
  const found = [...dom.document.querySelectorAll('button')].find((b) => b.textContent === label)

  assert.ok(found, label)

  return found
}

async function open(canEdit = true) {
  await act(async () => root.render(<Harness canEdit={canEdit} />))
  // Wrapped, or awaiting this helper would wait for the person's answer too.
  const settled = ask({ action: 'Draft the plan', itemIds: ['i1'] }).then(
    (value) => value,
    (error: { code?: string }) => error.code,
  )

  await settle()

  return { settled }
}

beforeEach(() => {
  sends.length = 0
  status = 'queued'
  failSend = false
  client = new QueryClient()
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  root = createRoot(container as unknown as HTMLElement)
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
  dom.document.body.replaceChildren()
})

test('confirming sends exactly what the person saw, and its progress is followed', async () => {
  const answer = await open()
  const { body } = dom.document

  for (const text of ['Wake Planner?', 'Draft the plan', 'Book the venue'])
    assert.ok(body.textContent.includes(text), text)
  // Not ready at once: a second click meant for the page must not confirm.
  assert.equal(button('Wake Bot').disabled, true)
  await settle(650)
  await act(async () => button('Wake Bot').click())
  await settle()
  assert.equal(sends.length, 1)
  const [{ requestId, ...sent }] = sends

  assert.deepEqual(sent, { botId: 'bot-1', action: 'Draft the plan', itemIds: ['i1'] })
  assert.deepEqual(await answer.settled, { requestId, status: 'queued' })
  status = 'delivered'
  await act(() => client.refetchQueries())
  await settle()
  assert.ok(body.textContent.includes('Delivered to Planner: Draft the plan'))
})

test('cancelling sends nothing and tells the page', async () => {
  const answer = await open()

  await act(async () => button('Cancel').click())
  assert.equal(await answer.settled, 'cancelled')
  assert.deepEqual(sends, [])
})

test('trying again after a failed send repeats the same request', async () => {
  failSend = true
  const answer = await open()

  await settle(650)
  await act(async () => button('Wake Bot').click())
  await settle()
  failSend = false
  await act(async () => button('Wake Bot').click())
  await settle()
  assert.equal(sends.length, 2)
  assert.deepEqual(sends[0], sends[1])
  assert.deepEqual(await answer.settled, { requestId: sends[0]?.requestId, status: 'queued' })
})

test('a Viewer is not asked, and cannot wake the Bot', async () => {
  const answer = await open(false)

  assert.equal(await answer.settled, 'forbidden')
  assert.ok(!dom.document.body.textContent.includes('Planner'))
})
