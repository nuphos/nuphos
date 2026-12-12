import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useLayoutEffect } from 'react'

import { useOAuthAttempt } from './useOAuthAttempt'

test('replacing a provider or team invalidates only the pending authorization', async () => {
  const dom = new Window()
  const cancelled: string[] = []
  const cancel = (id: string) => {
    cancelled.push(id)

    return Promise.resolve()
  }

  const globals = {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = new Map(
    Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  )

  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }

  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  let begin!: ReturnType<typeof useOAuthAttempt>

  function Dialog({ teamId }: { teamId: string }) {
    const start = useOAuthAttempt(true, teamId, cancel)

    useLayoutEffect(() => {
      begin = start
    })

    return null
  }

  const render = async (key: string, teamId: string) => {
    await act(() => root.render(createElement(Dialog, { key, teamId })))
  }

  try {
    await render('jira', 'one')
    const jira = begin()

    await render('asana', 'one')
    const asana = begin()

    assert.equal(jira(), false)
    await render('asana', 'two')
    assert.equal(asana(), false)
    const completed = begin()

    assert.equal(completed(), true)
    await act(() => root.render(null))
    assert.deepEqual(cancelled, ['one', 'one'])
  } finally {
    await act(() => root.unmount())
    for (const key of Object.keys(globals)) {
      const descriptor = previous.get(key)

      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
