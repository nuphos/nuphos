import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

type Instance = {
  id: string
  label: string
  provider: string
  status: string
  local?: { deviceLabel: string; online?: boolean; box?: { provider: string } }
}

let state: {
  runtimeInstances: Instance[]
  runtimeInstancesLoading: boolean
  runtimeInstancesError: unknown
} = { runtimeInstances: [], runtimeInstancesLoading: false, runtimeInstancesError: null }

mock.module('../agent/panel/useNewConversationRuntime', () => ({
  useNewConversationRuntime: () => state,
}))

const { useBotRuntimeCard } = await import('./BotImportRuntime')

const mac = {
  id: 'mac',
  label: 'Mac',
  provider: 'claude-code',
  status: 'active',
  local: { deviceLabel: 'Home Mac', online: true },
}
const box = {
  id: 'box',
  label: 'Box',
  provider: 'claude-code',
  status: 'active',
  local: { deviceLabel: 'Research Box', online: false, box: { provider: 'instabox' } },
}

function run(next: Partial<typeof state>, targetId?: string) {
  state = {
    runtimeInstances: [],
    runtimeInstancesLoading: false,
    runtimeInstancesError: null,
    ...next,
  }
  let result: ReturnType<typeof useBotRuntimeCard> | undefined

  const Probe = () => {
    result = useBotRuntimeCard('team', targetId)

    return result.card
  }
  const html = renderToStaticMarkup(createElement(Probe))

  return { blocked: result!.blocked, html }
}

test('it blocks while the runtimes load', () => {
  const { blocked, html } = run({ runtimeInstancesLoading: true })

  assert.equal(blocked, true)
  assert.equal(html, '')
})

test('it blocks with a warning when there is no runtime at all', () => {
  const { blocked, html } = run({})

  assert.equal(blocked, true)
  assert.match(html, /No runtime yet/)
})

test('it does not block when the list failed to load', () => {
  const { blocked, html } = run({ runtimeInstancesError: new Error('offline') })

  assert.equal(blocked, false)
  assert.equal(html, '')
})

test('it names no runtime until the server has placed the import', () => {
  const { blocked, html } = run({ runtimeInstances: [mac] })

  assert.equal(blocked, false)
  assert.equal(html, '')
})

test('it shows the runtime the server placed the import on', () => {
  const { blocked, html } = run({ runtimeInstances: [mac, box] }, 'mac')

  assert.equal(blocked, false)
  assert.match(html, /Home Mac/)
  assert.match(html, /Ready/)
})

test('a paused Box takes the import and says it starts on the first message', () => {
  const { blocked, html } = run({ runtimeInstances: [mac, box] }, 'box')

  assert.equal(blocked, false)
  assert.match(html, /Research Box/)
  assert.match(html, /Paused/)
  assert.match(html, /Starts when you send the first message/)
})
