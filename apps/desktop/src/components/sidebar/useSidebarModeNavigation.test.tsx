import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { SidebarPage } from './swipe-gesture'
import type { Section } from './types'

// The Bots page with one Bot chat, and the Tasks page with one Task.
const sections: Section[] = [
  { title: 'Channels', items: [{ key: 'agent-session:bot-chat', label: 'Bot', enabled: true }] },
  {
    title: 'Tasks',
    items: [{ key: 'agent-session:task', label: 'Task', enabled: true, task: true }],
  },
]

test('switching to Bots opens its Bot in the same call, with no frame of the empty page between', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const events: string[] = []
  let change: ((page: SidebarPage) => void) | undefined
  const Probe = () => {
    change = useSidebarModeNavigation(
      (page) => events.push(`page ${page}`),
      sections,
      {
        // The Tasks page, on its New task page: nothing open.
        scope: { kind: 'team', teamId: 'team' },
        active: 'team.agent',
        onSelect: (key: string) => events.push(`open ${key}`),
      } as never,
      { current: null },
      null,
    )

    return null
  }

  try {
    await act(() => root.render(createElement(Probe)))
    change!(0)
    // Both in the one call: React renders them together, so Bots never shows without its Bot.
    assert.deepEqual(events, ['page 0', 'open agent-session:bot-chat'])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('external navigation follows the selected row without restoring the previous page selection', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const pages: SidebarPage[] = []
  const revealed: unknown[] = []
  const onPage = (page: SidebarPage) => pages.push(page)
  const ref = { current: container as unknown as HTMLDivElement }
  const Probe = ({ id, loading }: { id: string; loading: boolean }) => {
    const rows = sections.map((section) => ({
      ...section,
      loading,
      items: section.items.map((item) => ({ ...item, active: item.key === id })),
    }))

    useSidebarModeNavigation(
      onPage,
      rows,
      {
        scope: { kind: 'team', teamId: 'team' },
        active: 'team.agent',
        onSelect: () => assert.fail('must not navigate again'),
      } as never,
      ref,
      id,
    )

    return null
  }
  const render = (id: string, loading = false) =>
    act(() => root.render(createElement(Probe, { id, loading })))

  try {
    for (const [attr, id] of [
      ['data-pin-slot', 'bot-chat'],
      ['data-task-reflow-key', 'task'],
    ] as const) {
      const row = dom.document.createElement('div')

      row.setAttribute(attr, `agent-session:${id}`)
      row.scrollIntoView = (options) => revealed.push([id, options])
      container.append(row)
    }
    await render('agent-session:bot-chat')
    await render('agent-session:task', true)
    assert.deepEqual(pages, [0])
    await render('agent-session:task')
    await render('agent-session:task')
    assert.deepEqual(pages, [0, 1])
    assert.deepEqual(revealed, [
      ['bot-chat', { block: 'nearest', inline: 'nearest' }],
      ['task', { block: 'nearest', inline: 'nearest' }],
    ])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('switching to a Tasks page that is still loading does not open New Bot', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const events: string[] = []
  let change: ((page: SidebarPage) => void) | undefined
  const loadingTasks: Section[] = [
    { title: 'Channels', items: [] },
    { title: 'Tasks', items: [], loading: true },
  ]
  const Probe = () => {
    change = useSidebarModeNavigation(
      (page) => events.push(`page ${page}`),
      loadingTasks,
      {
        scope: { kind: 'team', teamId: 'team-loading' },
        active: 'agent-session:bot-chat',
        onSelect: (key: string) => events.push(`open ${key}`),
      } as never,
      { current: null },
      null,
    )

    return null
  }

  try {
    await act(() => root.render(createElement(Probe)))
    change!(1)
    // New Bot would select a Bots row, and the sidebar would follow it back to Bots (#7824).
    assert.deepEqual(events, ['page 1'])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a Bots row finishing its load does not pull the sidebar back from the Tasks page the user opened', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const pages: SidebarPage[] = []
  const onPage = (page: SidebarPage) => pages.push(page)
  const ref = { current: null }
  let change: ((page: SidebarPage) => void) | undefined
  const Probe = ({ loading }: { loading: boolean }) => {
    change = useSidebarModeNavigation(
      onPage,
      [
        {
          title: 'Channels',
          loading,
          items: [{ key: 'agent-session:bot-chat', label: 'Bot', enabled: true, active: true }],
        },
        { title: 'Tasks', items: [], loading: true },
      ],
      {
        scope: { kind: 'team', teamId: 'team-follow' },
        active: 'agent-session:bot-chat',
        onSelect: () => assert.fail('must not navigate'),
      } as never,
      ref,
      'bot-chat',
    )

    return null
  }

  try {
    await act(() => root.render(createElement(Probe, { loading: true })))
    // The user opens Tasks while the Bots list is still loading; the Bot row finishes loading after.
    change!(1)
    await act(() => root.render(createElement(Probe, { loading: false })))
    assert.deepEqual(pages, [1])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('an open chat whose row is not listed yet does not pull the sidebar back from the Tasks page the user opened', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const pages: SidebarPage[] = []
  const onPage = (page: SidebarPage) => pages.push(page)
  const ref = { current: null }
  let change: ((page: SidebarPage) => void) | undefined
  const Probe = ({ loading }: { loading: boolean }) => {
    change = useSidebarModeNavigation(
      onPage,
      [
        {
          title: 'Channels',
          loading,
          // The list has not arrived: the open chat has no row to mark yet.
          items: loading
            ? []
            : [{ key: 'agent-session:bot-chat', label: 'Bot', enabled: true, active: true }],
        },
        { title: 'Tasks', items: [], loading: true },
      ],
      {
        scope: { kind: 'team', teamId: 'team-unlisted' },
        active: 'team.agent-conversation',
        onSelect: () => assert.fail('must not navigate'),
      } as never,
      ref,
      'bot-chat',
    )

    return null
  }

  try {
    await act(() => root.render(createElement(Probe, { loading: true })))
    // The user opens Tasks before the Bots list arrives (#7824).
    change!(1)
    await act(() => root.render(createElement(Probe, { loading: false })))
    assert.deepEqual(pages, [1])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a chat reopened after the Inbox covered it moves the sidebar to its page again', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const pages: SidebarPage[] = []
  const onPage = (page: SidebarPage) => pages.push(page)
  const ref = { current: null }
  let change: ((page: SidebarPage) => void) | undefined
  // Sidebar passes no open chat while the Inbox covers it, and its row stops being active.
  const Probe = ({ shown }: { shown: boolean }) => {
    change = useSidebarModeNavigation(
      onPage,
      [
        {
          title: 'Channels',
          items: [{ key: 'agent-session:bot-chat', label: 'Bot', enabled: true, active: shown }],
        },
        { title: 'Tasks', items: [], loading: true },
      ],
      {
        scope: { kind: 'team', teamId: 'team-reopened' },
        active: shown ? 'team.agent-conversation' : 'team.inbox',
        onSelect: () => {},
      } as never,
      ref,
      shown ? 'bot-chat' : null,
    )

    return null
  }

  try {
    await act(() => root.render(createElement(Probe, { shown: true })))
    change!(2)
    await act(() => root.render(createElement(Probe, { shown: false })))
    await act(() => root.render(createElement(Probe, { shown: true })))
    assert.deepEqual(pages, [0, 2, 0])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('an open chat with no row in either list still moves the sidebar to its page', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const pages: SidebarPage[] = []
  const onPage = (page: SidebarPage) => pages.push(page)
  const ref = { current: null }
  const Probe = ({ id, loading }: { id: string; loading: boolean }) => {
    useSidebarModeNavigation(
      onPage,
      sections.map((section) => ({ ...section, loading })),
      { scope: { kind: 'team', teamId: 'team' }, active: 'team.agent' } as never,
      ref,
      id,
      id === 'own-bot-session' ? 0 : 1,
    )

    return null
  }
  const render = (id: string, loading = false) =>
    act(() => root.render(createElement(Probe, { id, loading })))

  try {
    await render('teammate-task', true)
    assert.deepEqual(pages, [])
    await render('teammate-task')
    await render('teammate-task')
    await render('own-bot-session')
    assert.deepEqual(pages, [1, 0])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('an unlisted chat waits for its kind, and a page chosen by hand then holds', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    location: dom.location,
    navigator: dom.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { useSidebarModeNavigation } = await import('./useSidebarModeNavigation')
  const { useOpenChatPage } = await import('./open-chat-page')
  const { markUnstored } = await import('../channels/channelKind')
  const { api } = await import('../../api')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const getConversation = api.agentGetConversation
  const answers = new Map<string, (detail: object) => void>()

  api.agentGetConversation = ((sessionId: string) =>
    new Promise((resolve) => {
      answers.set(sessionId, (detail) => resolve({ sessionId, ...detail } as never))
    })) as typeof getConversation
  const pages: SidebarPage[] = []
  const onPage = (page: SidebarPage) => pages.push(page)
  const ref = { current: null }
  let change: ((page: SidebarPage) => void) | undefined
  const Probe = ({ id, listed = [] }: { id: string; listed?: object[] }) => {
    change = useSidebarModeNavigation(
      onPage,
      sections,
      { scope: { kind: 'team', teamId: 'team' }, active: 'team.inbox' } as never,
      ref,
      id,
      useOpenChatPage(listed as never, 'team', id),
    )

    return null
  }
  const render = (id: string, listed?: object[]) =>
    act(() => root.render(createElement(Probe, { id, listed })))
  const answer = (id: string, detail: object = {}) => act(async () => answers.get(id)!(detail))

  try {
    await render('unlisted-bot-chat')
    assert.deepEqual(pages, [])
    await answer('unlisted-bot-chat', { kind: 'channel' })
    assert.deepEqual(pages, [0])

    // A page chosen by hand while the kind is unknown holds once it resolves.
    await render('chosen-bot-chat')
    await act(() => change!(2))
    await answer('chosen-bot-chat', { kind: 'channel' })
    assert.deepEqual(pages, [0, 2])

    await render('unlisted-task')
    await answer('unlisted-task')
    assert.deepEqual(pages, [0, 2, 1])

    // A Bot's own session is known by its face.
    await render('archived-bot-session')
    await answer('archived-bot-session', { avatar: 'bot' })
    assert.deepEqual(pages, [0, 2, 1, 0])

    // A chat the listing has needs no lookup.
    await render('listed-channel', [{ sessionId: 'listed-channel', kind: 'channel' }])
    assert.deepEqual(pages, [0, 2, 1, 0, 0])
    assert.equal(answers.has('listed-channel'), false)

    // A chat still being sent for the first time has nothing to read yet.
    markUnstored('unsent-task')
    await render('unsent-task')
    assert.equal(answers.has('unsent-task'), false)
  } finally {
    api.agentGetConversation = getConversation
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
