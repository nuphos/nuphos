import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

const now = '2026-01-01T00:00:00Z'
const summary = { botId: null, createdAt: now, updatedAt: now }
const noop = () => {
  /* No updates are sent in these tests. */
}
const subscribe = () => noop
let folders: { id: string; name: string }[] | null = [{ id: 'planning', name: 'Planning' }]

mock.module('../api', () => ({
  api: {
    onTeamBoardChanges: subscribe,
    teamBoardsList: async () => [
      { ...summary, id: 'nested', title: 'Nested board', folderId: 'planning' },
      { ...summary, id: 'orphan', title: 'Orphan board', folderId: 'missing' },
    ],
    teamBoardFolders: async () => folders,
  },
  parseAtlasError: () => ({}),
  decideErrorToast: () => ({}),
  isNotFound: () => false,
}))

const dom = new Window()

Object.assign(dom, {
  api: {
    onAgentChanges: subscribe,
    agentFollowChanges: async () => noop(),
    onTeamBoardChanges: subscribe,
  },
})
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { TeamBoardsList } = await import('./TeamBoardsList')
const { TeamBoardFrame } = await import('./TeamBoardFrame')

for (const mode of ['editor', 'viewer', 'legacy']) {
  test(`folder list in ${mode} mode`, async () => {
    const client = new QueryClient()
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)

    folders = mode === 'legacy' ? null : [{ id: 'planning', name: 'Planning' }]

    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <TeamBoardsList teamId="team" canEdit={mode !== 'viewer'} onOpenBoard={noop} />
          </QueryClientProvider>,
        )
      })
      await act(async () => {
        await client.refetchQueries()
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      const buttons = [...container.querySelectorAll('button')]
      const orphan = buttons.find((button) => button.textContent.includes('Orphan board'))
      const nested = buttons.find((button) => button.textContent.includes('Nested board'))

      assert.ok(orphan)
      assert.ok(nested)
      assert.equal(orphan.closest('section'), null)
      assert.equal(Boolean(nested.closest('section')), mode !== 'legacy')
      assert.equal(
        buttons.some((button) => button.textContent === 'New folder'),
        mode === 'editor',
      )
      for (const selector of [
        '[role="combobox"]',
        '[title="Planning — click to rename"]',
        '[aria-label="Delete folder"]',
      ])
        assert.equal(Boolean(container.querySelector(selector)), mode === 'editor', selector)
    } finally {
      await act(async () => root.unmount())
      client.clear()
      container.remove()
    }
  })
}

test('a board whose page changed gets a new frame instead of a swapped srcdoc', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const show = (html: string, title: string) =>
    act(async () => {
      root.render(
        <TeamBoardFrame
          teamId="team"
          boardId="board"
          title={title}
          html={html}
          items={undefined}
          theme="light"
        />,
      )
    })

  try {
    await show('<p>First page</p>', 'Board')
    const first = container.querySelector('iframe')

    await show('<p>First page</p>', 'Renamed')
    assert.equal(container.querySelector('iframe'), first)
    await show('<p>Second page</p>', 'Renamed')
    const second = container.querySelector('iframe')

    assert.ok(first && second)
    assert.notEqual(second, first)
    assert.match(second.getAttribute('srcdoc') ?? '', /Second page/)
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

test('only the opaque board frame presenting the document nonce gets a port', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const nonce = 'fixture-document-nonce'
  const randomUUID = spyOn(crypto, 'randomUUID').mockReturnValue(
    nonce as ReturnType<typeof crypto.randomUUID>,
  )

  try {
    await act(async () => {
      root.render(
        <TeamBoardFrame
          teamId="team"
          boardId="board"
          title="Board"
          html="<p>Example</p>"
          items={undefined}
          theme="light"
          onWake={async () => null}
        />,
      )
    })
    const frame = container.querySelector('iframe')

    assert.ok(frame)
    const postMessage = mock((_data: unknown, _origin: string, ports: MessagePort[]) => {
      ports.forEach((port) => port.close())
    })
    const frameWindow = { postMessage }

    Object.defineProperty(frame, 'contentWindow', { value: frameWindow })
    const ready = (source: object, origin: string, value: string) => {
      const event = new dom.Event('message')

      Object.assign(event, { source, origin, data: { nuphosBoardReady: value } })
      dom.dispatchEvent(event)
    }

    ready({}, 'null', nonce)
    ready(frameWindow, 'https://example.test', nonce)
    ready(frameWindow, 'null', 'other-document')
    assert.equal(postMessage.mock.calls.length, 0)
    ready(frameWindow, 'null', nonce)
    assert.equal(postMessage.mock.calls.length, 1)
    const first = postMessage.mock.calls[0]

    assert.ok(first)
    const [message, origin, ports] = first

    assert.deepEqual(message, { nuphosBoard: nonce, boardId: 'board', theme: 'light' })
    assert.equal(origin, '*')
    assert.equal(ports.length, 1)
  } finally {
    await act(async () => root.unmount())
    randomUUID.mockRestore()
    container.remove()
  }
})

test('a link clicked in the board goes to the browser, once per click and only from its frame', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const nonce = 'fixture-link-nonce'
  const randomUUID = spyOn(crypto, 'randomUUID').mockReturnValue(
    nonce as ReturnType<typeof crypto.randomUUID>,
  )
  const open = spyOn(dom, 'open').mockReturnValue(null)
  const activation = { isActive: true }

  Object.defineProperty(dom.navigator, 'userActivation', { configurable: true, value: activation })

  try {
    await act(async () => {
      root.render(
        <TeamBoardFrame
          teamId="team"
          boardId="board"
          title="Board"
          html="<p>Example</p>"
          items={undefined}
          theme="light"
        />,
      )
    })
    const frame = container.querySelector('iframe')

    assert.ok(frame)
    const frameWindow = { postMessage: noop }

    Object.defineProperty(frame, 'contentWindow', { value: frameWindow })
    Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => frame })
    const send = (source: object, message: string, channel = nonce) => {
      const event = new dom.Event('message')

      Object.assign(event, { source, data: { nuphosArtifact: channel, type: 'open', message } })
      dom.dispatchEvent(event)
    }

    send({}, 'https://example.com/other-window')
    send(frameWindow, 'https://example.com/other-document', 'another-nonce')
    send(frameWindow, 'mailto:someone@example.com')
    activation.isActive = false
    send(frameWindow, 'https://example.com/no-click')
    assert.equal(open.mock.calls.length, 0)
    activation.isActive = true
    send(frameWindow, 'https://example.com/clicked')
    send(frameWindow, 'https://example.com/burst')
    assert.deepEqual(open.mock.calls, [['https://example.com/clicked', '_blank', 'noopener']])
  } finally {
    await act(async () => root.unmount())
    Reflect.deleteProperty(dom.document, 'activeElement')
    Reflect.deleteProperty(dom.navigator, 'userActivation')
    open.mockRestore()
    randomUUID.mockRestore()
    container.remove()
  }
})
