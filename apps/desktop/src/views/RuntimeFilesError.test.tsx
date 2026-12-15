import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { queryKeys } from '../lib/query/keys'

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

const { createRoot } = await import('react-dom/client')
const { RuntimeFilesError } = await import('./RuntimeFilesError')

// #4301 and #4304: the button said "Open conversation"; it names the Task the file came from.
test('a file Files cannot load offers to open its Task', async () => {
  const opened: string[] = []
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  client.setQueryData(queryKeys.agentSessions('team'), [
    { sessionId: 'task-1', title: 'Weekly metrics' },
  ])
  dom.document.body.append(container)
  await act(async () => {
    createRoot(container as unknown as HTMLElement).render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RuntimeFilesError, {
          teamId: 'team',
          error: 'File not found',
          filePath: '/workspace/report.md',
          source: { label: 'Runtime', sessionId: 'task-1' },
          onRetry: () => undefined,
          onOpenConversation: (sessionId: string) => opened.push(sessionId),
        }),
      ),
    )
  })
  const open = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Weekly metrics',
  )

  assert.ok(open, 'the button names the Task')
  await act(async () => open.click())
  assert.deepEqual(opened, ['task-1'])
})

// A Bot's one-to-one channel is a chat, not the Bot's own session row.
test('a file linked in a Bot chat names the Bot', async () => {
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  client.setQueryData(queryKeys.agentSessions('team'), [
    {
      sessionId: 'bot-chat',
      kind: 'channel',
      faces: [{ id: 'bot', name: 'Metrics Bot', agent: { avatar: '07-ada' } }],
    },
  ])
  dom.document.body.append(container)
  await act(async () => {
    createRoot(container as unknown as HTMLElement).render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RuntimeFilesError, {
          teamId: 'team',
          error: 'File not found',
          filePath: '/workspace/report.md',
          source: { label: 'Runtime', sessionId: 'bot-chat' },
          onRetry: () => undefined,
          onOpenConversation: () => undefined,
        }),
      ),
    )
  })
  assert.ok([...container.querySelectorAll('button')].some((b) => b.textContent === 'Metrics Bot'))
})

test('a source chat the sidebar has not listed reads Open', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  await act(async () => {
    createRoot(container as unknown as HTMLElement).render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(RuntimeFilesError, {
          teamId: 'team',
          error: 'File not found',
          filePath: '/workspace/report.md',
          source: { label: 'Runtime', sessionId: 'task-archived' },
          onRetry: () => undefined,
          onOpenConversation: () => undefined,
        }),
      ),
    )
  })
  assert.ok([...container.querySelectorAll('button')].some((b) => b.textContent === 'Open'))
})

test('forbidden_path hides internal path, removes Try again, and promotes source button to primary', async () => {
  const client = new QueryClient()
  const container = dom.document.createElement('div')

  client.setQueryData(queryKeys.agentSessions('team'), [
    { sessionId: 'task-1', title: 'Weekly metrics' },
  ])
  dom.document.body.append(container)
  await act(async () => {
    createRoot(container as unknown as HTMLElement).render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(RuntimeFilesError, {
          teamId: 'team',
          error: 'Not allowed to preview this file.',
          errorCode: 'forbidden_path',
          filePath:
            '/data/home/.local/share/nuphos/agent/users/u1/antigravity-home/.gemini/antigravity-cli/brain/conv-1/report.md',
          source: { label: 'Computer', sessionId: 'task-1' },
          onRetry: () => undefined,
          onOpenConversation: () => undefined,
        }),
      ),
    )
  })
  const text = container.textContent ?? ''

  assert.ok(text.includes("You can't open this file here"))
  assert.ok(text.includes('report.md'))
  assert.ok(!text.includes('antigravity-home'))
  assert.ok(!text.includes('.gemini'))
  const buttons = [...container.querySelectorAll('button')]

  assert.equal(buttons.length, 1)
  assert.equal(buttons[0]?.textContent, 'Weekly metrics')
})

test('deterministic error without a source shows no dead button; connection error offers Try again', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(RuntimeFilesError, {
          teamId: 'team',
          error: 'This file was moved or deleted on the computer.',
          errorCode: 'file_not_found',
          filePath: '/workspace/docs/report.md',
          source: null,
          onRetry: () => undefined,
          onOpenConversation: () => undefined,
        }),
      ),
    )
  })
  assert.ok((container.textContent ?? '').includes('This file is gone'))
  assert.ok((container.textContent ?? '').includes('docs/report.md'))
  assert.equal(container.querySelectorAll('button').length, 0)

  let retried = 0

  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(RuntimeFilesError, {
          teamId: 'team',
          error: 'Could not reach the computer running this task.',
          errorCode: 'runtime_file_unavailable',
          filePath: '/workspace/',
          isDirectory: true,
          source: { label: 'Computer', sessionId: 'task-1' },
          onRetry: () => {
            retried += 1
          },
          onOpenConversation: () => undefined,
        }),
      ),
    )
  })
  assert.ok((container.textContent ?? '').includes("Can't reach the computer"))
  assert.ok((container.textContent ?? '').includes("Couldn't load this folder."))
  const tryAgain = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Try again',
  )

  assert.ok(tryAgain)
  await act(async () => tryAgain.click())
  assert.equal(retried, 1)

  // Unknown backend error codes show the server's own message instead of "Can't reach the computer".
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(RuntimeFilesError, {
          teamId: 'team',
          error: 'This runtime is no longer available to you.',
          errorCode: 'runtime_not_found',
          filePath: '/workspace/report.md',
          source: null,
          onRetry: () => undefined,
          onOpenConversation: () => undefined,
        }),
      ),
    )
  })
  assert.ok((container.textContent ?? '').includes('Preview unavailable'))
  assert.ok((container.textContent ?? '').includes('This runtime is no longer available to you.'))
  assert.ok(!(container.textContent ?? '').includes("Can't reach the computer"))
  assert.equal(container.querySelectorAll('button').length, 0)
})
