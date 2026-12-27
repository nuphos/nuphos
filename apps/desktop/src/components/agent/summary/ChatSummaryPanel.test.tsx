import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

mock.module('./useChatSummary', () => ({
  useChatSummary: () => ({ loaded: true, conversation: undefined, threads: [], outputs: [] }),
}))
const runtimeStates = await import('../../../lib/agentRuntimeStates')
const liveToolOutput = await import('../../../lib/liveToolOutput')
const summaryPanel = await import('../../../lib/chatSummaryPanel')
let mockedRuntimeStates = new Map()

mock.module('../../../lib/agentRuntimeStates', () => ({
  ...runtimeStates,
  useAgentRuntimeStates: () => mockedRuntimeStates,
}))
mock.module('../../../lib/chatSummaryPanel', () => ({
  ...summaryPanel,
  useChatSummaryDocked: () => false,
}))
mock.module('./ChatSummaryTriggers', () => ({ ChatSummaryTriggers: () => null }))

const { ChatSummaryPanel } = await import('./ChatSummaryPanel')
const { useSummaryMotion } = await import('./summaryPlacement')

const SLIDES_IN = /t-summary-in|t-summary-slot-in/

// #4072: with the panel open, switching to another Bot or Task mounts it again,
// and it slid in again each time.
test('a panel mounted open, as when another chat takes the pane, does not slide in', () => {
  const markup = renderToStaticMarkup(
    <ChatSummaryPanel
      open
      sessionId="bot-2"
      teamId="team"
      onOpenLink={() => {}}
      onOpenSession={() => {}}
      onOpenRequest={() => {}}
      requests={[]}
      requestsLoaded
      requestsFailed={false}
    />,
  )

  assert.match(markup, /<aside/)
  assert.doesNotMatch(markup, SLIDES_IN)
})

test('Background tasks shows live SSE output when runtimeState terminal has no output field', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    Element: dom.Element,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div') as unknown as HTMLElement
  const root = createRoot(container)

  mockedRuntimeStates = new Map([
    [
      'sess-live',
      {
        state: 'active',
        tools: [
          {
            id: 'call-live',
            status: 'in_progress',
            terminal: { terminalId: 'call-live', command: 'npm run dev', status: 'running' },
          },
        ],
      },
    ],
  ])
  liveToolOutput.applyLiveToolOutputDelta('sess-live', {
    type: 'tool-output-delta',
    toolCallId: 'call-live',
    stream: 'stdout',
    delta: 'server ready on :3000\n',
  })

  try {
    await act(() =>
      root.render(
        <ChatSummaryPanel
          open
          sessionId="sess-live"
          teamId="team"
          onOpenLink={() => {}}
          onOpenSession={() => {}}
          onOpenRequest={() => {}}
          requests={[]}
          requestsLoaded
          requestsFailed={false}
        />,
      ),
    )
    const trigger = Array.from(dom.document.body.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('npm run dev'),
    ) as HTMLButtonElement | undefined

    assert.ok(trigger, 'expected collapsible trigger for running command')
    await act(() => trigger.click())
    assert.match(dom.document.body.textContent ?? '', /npm run dev/)
    assert.match(dom.document.body.textContent ?? '', /server ready on :3000/)
  } finally {
    act(() => root.unmount())
    mockedRuntimeStates = new Map()
    liveToolOutput.clearLiveToolOutput('sess-live')
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
  }
})

test('a panel slides in when it opens and out when it closes', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    Element: dom.Element,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const seen: unknown[] = []
  const Probe = ({ open }: { open: boolean }) => {
    const { mounted, motion } = useSummaryMotion(open)

    seen.push(mounted && motion)

    return null
  }

  try {
    await act(() => root.render(createElement(Probe, { open: false })))
    await act(() => root.render(createElement(Probe, { open: true })))
    assert.equal(seen.at(-1), 'in')
    await act(() => root.render(createElement(Probe, { open: false })))
    assert.equal(seen.at(-1), 'out')
    // Mounted open, then reopened while it slides shut: it slides in again.
    await act(() => root.render(createElement(Probe, { open: true, key: 'b' })))
    assert.equal(seen.at(-1), null)
    await act(() => root.render(createElement(Probe, { open: false, key: 'b' })))
    await act(() => root.render(createElement(Probe, { open: true, key: 'b' })))
    assert.equal(seen.at(-1), 'in')
  } finally {
    act(() => root.unmount())
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
  }
})
