import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useEffect } from 'react'

import type { AgentCredentialOptions, AgentCredentialSelection } from '../../../api'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/components/agent/panel/credentialCounts.test.tsx
// "N of M selected" says what is on screen: M rows to tick, N of them ticked.

// Plain elements in place of the menu, which opens itself.
const plain = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
const Menu = ({
  children,
  onOpenChange,
}: {
  children?: ReactNode
  onOpenChange: (open: boolean) => void
}) => {
  useEffect(() => onOpenChange(true), [])

  return createElement('div', null, children)
}
const checkbox = ({ children, checked }: { children?: ReactNode; checked?: boolean }) =>
  createElement('div', { role: 'menuitemcheckbox', 'aria-checked': Boolean(checked) }, children)
let personal: unknown

mock.module('../../ui/menu', () => ({
  Menu,
  MenuTrigger: plain,
  MenuContent: plain,
  MenuItem: plain,
  MenuSubmenu: plain,
  MenuSubmenuTrigger: plain,
  MenuCheckboxItem: checkbox,
}))
mock.module('../summary/ChatSummaryRows', () => ({ SummaryMenuRow: () => null }))
mock.module('../../CloudLogo', () => ({ CloudLogo: () => null }))
mock.module('../../../lib/query/account', () => ({
  usePersonalCredentialsQuery: () => ({ data: personal }),
  personalCredentialsChanged: async () => {},
}))

const { CredentialSelectorButton } = await import('./CredentialSelectorButton')
const { EMPTY_CREDENTIAL_OPTIONS } = await import('./constants')
const { emptyCredentialAccess } = await import('./credentialAccess')

const own = (provider: string, login: string) => ({ provider, login, status: 'connected' })
const options = {
  ...EMPTY_CREDENTIAL_OPTIONS,
  githubInstallations: [{ installationId: '1', accountLogin: 'acme', accountType: 'Organization' }],
  linearWorkspaces: [{ workspaceId: 'w1', label: 'Acme', workspaceName: 'Acme' }],
  personalCredentials: [
    own('github', 'octo-work'),
    own('github', 'octo-home'),
    own('linear', 'sam@example.com'),
    own('gmail', 'sam@example.com'),
    own('gmail', 'sam.home@example.com'),
    own('gmail', 'sam.club@example.com'),
  ],
} as unknown as AgentCredentialOptions
const read = options.personalCredentials.map((account, i) => ({ id: `c${i}`, ...account }))

async function render(value: AgentCredentialSelection, given = options) {
  const dom = new Window()

  for (const [key, global] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value: global })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const show = (next: AgentCredentialSelection) =>
    act(() =>
      root.render(
        createElement(CredentialSelectorButton, {
          options: given,
          value: next,
          saving: false,
          unseen: undefined,
          onOpen: () => {},
          onChange: (picked: AgentCredentialSelection) => {
            saved = picked
          },
          hero: false,
          personalIdentity: true,
        }),
      ),
    )
  let saved = value

  await show(value)

  return {
    /** The credentials picker comes first: what it says, beside the rows it draws. */
    said: () =>
      container.textContent
        ?.match(/(\d{1,3}) of (\d{1,3}) selected/)
        ?.slice(1)
        .map(Number),
    drawn: () => [
      container.querySelectorAll('[role="menuitemcheckbox"][aria-checked="true"]').length,
      container.querySelectorAll('[role="menuitemcheckbox"]').length,
    ],
    texts: () =>
      [...container.querySelectorAll('[role="menuitemcheckbox"]')].map((el) => el.textContent),
    press: async (text: string) => {
      const button = [...container.querySelectorAll('button')].find((b) => b.textContent === text)

      await act(async () => (button as unknown as HTMLElement).click())
      await show(saved)

      return saved
    },
    unmount: () => act(() => root.unmount()),
  }
}

const some = {
  ...emptyCredentialAccess(),
  githubInstallationIds: ['1'],
  personalCredentialIds: ['github', 'gmail'],
  teamIdentity: ['linear'],
} as AgentCredentialSelection

test('several accounts of one provider are one row, counted once', async () => {
  personal = read
  const { said, drawn, texts, unmount } = await render(some)

  // Two team connections, who each acts as, and three providers of the member's own.
  assert.deepEqual(drawn(), [4, 7])
  assert.deepEqual(said(), [4, 7])
  assert.ok(texts().includes('You (octo-work) · Personal+1 more'), texts().join(' | '))
  assert.ok(
    texts().includes('Gmail · You (sam@example.com) · Personal+2 more'),
    texts().join(' | '),
  )
  await unmount()
})

test('the rows and the count agree before the accounts are read, or when that fails', async () => {
  personal = undefined
  const { said, drawn, texts, unmount } = await render(some)

  assert.deepEqual(said(), drawn())
  assert.deepEqual(said(), [4, 7])
  assert.ok(texts().includes('Team connection acts as you (sam@example.com)'), texts().join(' | '))
  await unmount()
})

test('Select all and Clear all cover every row, who the team acts as included', async () => {
  personal = read
  const { said, drawn, press, unmount } = await render(some)
  const all = await press('Select all')

  assert.deepEqual(all.teamIdentity, [])
  assert.deepEqual(all.personalCredentialIds, ['github', 'linear', 'gmail'])
  assert.deepEqual(drawn(), [7, 7])
  assert.deepEqual(said(), [7, 7])

  const none = await press('Clear all')

  assert.deepEqual(none.teamIdentity, ['github', 'linear'])
  assert.deepEqual(none.personalCredentialIds, [])
  assert.deepEqual(drawn(), [0, 7])
  assert.deepEqual(said(), [0, 7])
  await unmount()
})

test('an account the options do not list yet is neither drawn nor counted', async () => {
  // The two lists load on their own: GitHub was just connected and the options are still the old ones.
  personal = read
  const { said, drawn, texts, press, unmount } = await render(
    { ...some, personalCredentialIds: ['gmail'] },
    {
      ...options,
      personalCredentials: options.personalCredentials.filter((c) => c.provider !== 'github'),
    },
  )

  // Two team connections, who Linear acts as, and the member's own Linear and Gmail.
  assert.deepEqual(drawn(), [2, 5])
  assert.deepEqual(said(), drawn())
  assert.ok(!texts().some((text) => text?.includes('octo')), texts().join(' | '))

  await press('Clear all')
  assert.deepEqual(drawn(), [0, 5])
  assert.deepEqual(said(), drawn())
  await unmount()
})
