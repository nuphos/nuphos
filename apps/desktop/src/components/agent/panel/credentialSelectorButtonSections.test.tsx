import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { PersonalCredential } from '../../../types'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/components/agent/panel/credentialSelectorButtonSections.test.tsx

// Plain elements in place of the menu, so every row renders without an open menu.
const item =
  (role: string) =>
  ({ children, hint, onClick }: { children?: ReactNode; hint?: ReactNode; onClick?: () => void }) =>
    createElement('div', { role, onClick }, children, hint && createElement('small', null, hint))
const signIns: [string, string | undefined][] = []

mock.module('../../ui/menu', () => ({
  MenuItem: item('menuitem'),
  MenuCheckboxItem: item('menuitemcheckbox'),
}))
mock.module('../../CloudLogo', () => ({ CloudLogo: () => null }))
mock.module('./CredentialSectionGroup', () => ({ CredentialSectionGroup: () => null }))
mock.module('../../../views/settings/personalCredentials', () => ({
  nameOf: (provider: string) => provider,
  connectPersonalCredential: async (provider: string, teamId: string | undefined) => {
    signIns.push([provider, teamId])

    return true
  },
}))

const { CredentialSelectorSectionList } = await import('./credentialSelectorButtonSections')

async function render(element: ReturnType<typeof createElement>) {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(element))

  return { container, unmount: () => act(() => root.unmount()) }
}

// No team binding of any provider: only the member's own rows are drawn.
const sections = new Proxy({}, { get: () => [] }) as never
const credential = (
  provider: PersonalCredential['provider'],
  login: string,
  status: PersonalCredential['status'],
  teamId: string | null = null,
): PersonalCredential => ({
  id: `${provider}-${login}`,
  provider,
  login,
  workspaceName: null,
  teamId,
  connectedAt: '2026-01-01T00:00:00.000Z',
  status,
})
const texts = (
  container: { querySelectorAll: (s: string) => Iterable<{ textContent: string | null }> },
  selector: string,
) => [...container.querySelectorAll(selector)].map((el) => el.textContent)

test('the selector offers Reconnect for an own account the provider refused', async () => {
  signIns.length = 0
  const personal = [
    credential('github', 'octo-dev', 'connected'),
    credential('gmail', 'sam@example.com', 'reconnect_required', 'team-1'),
  ]
  const { container, unmount } = await render(
    createElement(CredentialSelectorSectionList, {
      sections,
      value: { personalCredentialIds: [] } as never,
      unseen: undefined,
      personal,
      ownCredentials: [
        { provider: 'github', login: 'octo-dev', status: 'connected' },
        { provider: 'gmail', login: 'sam@example.com', status: 'reconnect_required' },
      ],
      onChange: () => null,
    }),
  )

  assert.deepEqual(texts(container, '[role="menuitem"] > span'), ['Reconnect sam@example.com'])
  assert.deepEqual(texts(container, '[role="menuitem"] small'), ['Reconnect required'])

  await act(() => (container.querySelector('[role="menuitem"]') as HTMLElement).click())
  assert.deepEqual(signIns, [['gmail', 'team-1']])
  await unmount()
})

test('a connected own account, or one from a backend without status, offers no Reconnect', async () => {
  const { container, unmount } = await render(
    createElement(CredentialSelectorSectionList, {
      sections,
      value: { personalCredentialIds: [] } as never,
      unseen: undefined,
      personal: [credential('github', 'octo-dev', 'connected')],
      ownCredentials: [{ provider: 'github', login: 'octo-dev' }],
      onChange: () => null,
    }),
  )

  assert.equal(container.querySelectorAll('[role="menuitemcheckbox"]').length, 1)
  assert.equal(container.querySelectorAll('[role="menuitem"]').length, 0)
  await unmount()
})
