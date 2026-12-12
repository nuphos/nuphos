import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useImperativeHandle } from 'react'

import type { WorkspaceController } from './useWorkspaceController'
import type { Ref } from 'react'

let receive: (event: { name: string; provider?: string }) => void
let connect: () => void
const opened: string[] = []
const selected: string[] = []

mock.module('../../api', () => ({
  api: {
    onConnectorStaleDeepLink: (handler: typeof receive) => {
      receive = handler
    },
    onBotTemplateDeepLink: mock(),
    onPersonalCredentialDeepLink: mock(),
  },
}))
mock.module('../../components/ui/toast', () => ({
  toast: {
    error: (_title: string, _detail: string, options: { action: { onClick: () => void } }) => {
      connect = options.action.onClick
    },
  },
}))
mock.module('../../views/cloud/team-home-bind-flow', () => ({
  TeamHomeBindFlow: ({ ref, teamId }: { ref: Ref<unknown>; teamId: string }) => {
    useImperativeHandle(ref, () => ({
      openIntegration: (key: string) => opened.push(`${teamId}/${key}`),
    }))

    return null
  },
}))
mock.module('../../components/channels/BotTemplateDialog', () => ({
  BotTemplateDialog: () => null,
}))
mock.module('../../components/sidebar/sidebarModeStore', () => ({
  setSidebarMode: mock(),
}))
mock.module('../../views/settings/personalCredentials', () => ({
  announcePersonalCredential: mock(),
}))
mock.module('../../views/BindGithubDialog', () => ({ BindGithubDialog: () => null }))
mock.module('../../views/BindGitlabDialog', () => ({ BindGitlabDialog: () => null }))

test('Connect opens the matched flow once and falls back for stale teams or legacy payloads', async () => {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    navigator: dom.navigator,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const { WorkspaceBindDialogs } = await import('./WorkspaceBindDialogs')
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const render = async (id: string) =>
    act(() =>
      root.render(
        createElement(WorkspaceBindDialogs, {
          ws: {
            currentTeam: { id },
            onSidebarSelect: (key: string) => selected.push(key),
          } as unknown as WorkspaceController,
        }),
      ),
    )

  await render('one')
  for (const provider of [undefined, 'unknown']) {
    receive({ name: 'GitHub', provider })
    await act(() => connect())
  }
  assert.deepEqual(selected, ['team.integrations', 'team.integrations'])
  receive({ name: 'GitHub', provider: 'github' })
  await act(() => connect())
  await render('one')
  assert.deepEqual(opened, ['one/github'])
  await render('two')
  receive({ name: 'GitLab', provider: 'gitlab' })
  await render('three')
  await act(() => connect())
  assert.deepEqual(opened, ['one/github'])
  assert.equal(selected.length, 3)
  await act(() => root.unmount())
})
