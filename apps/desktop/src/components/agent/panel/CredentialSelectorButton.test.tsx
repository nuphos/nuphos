import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentCredentialOptions, AgentCredentialSelection } from '../../../api'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/components/agent/panel/CredentialSelectorButton.test.tsx

// Plain elements in place of the menu, so its content renders without opening it.
const plain = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
const trigger = ({ children, title }: { children?: ReactNode; title?: string }) =>
  createElement('div', { 'data-chip': '', title }, children)

mock.module('../../ui/menu', () => ({
  Menu: plain,
  MenuTrigger: trigger,
  MenuContent: plain,
  MenuCheckboxItem: plain,
}))
mock.module('../summary/ChatSummaryRows', () => ({ SummaryMenuRow: () => null }))
mock.module('../../../lib/query/account', () => ({
  usePersonalCredentialsQuery: () => ({ data: null }),
}))
mock.module('./credentialSelectorButtonHooks', () => ({ useCredentialSections: () => [] }))
mock.module('./credentialSelectorButtonSections', () => ({
  CredentialSelectorSectionList: () => null,
}))

const { CredentialSelectorButton } = await import('./CredentialSelectorButton')
const { EMPTY_CREDENTIAL_OPTIONS } = await import('./constants')
const { emptyCredentialAccess } = await import('./credentialAccess')

const SERVER_ID = '65f000000000000000000001'
// What an administrator is offered: one AWS role, one custom MCP server and one computer.
const options: AgentCredentialOptions = {
  ...EMPTY_CREDENTIAL_OPTIONS,
  awsRoles: [
    {
      roleId: 'role-1',
      accountId: '123456789012',
      accountAlias: 'prod',
      roleArn: 'arn:aws:iam::123456789012:role/Nuphos',
    },
  ],
  mcpServers: [{ id: SERVER_ID, name: 'Homelab', url: 'https://1.1.1.1/mcp' }],
  devices: [{ deviceId: 'studio-mac', label: 'Studio Mac', platform: 'darwin' }],
}

async function render(value: AgentCredentialSelection) {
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
  const saved: AgentCredentialSelection[] = []

  await act(() =>
    root.render(
      createElement(CredentialSelectorButton, {
        options,
        value,
        saving: false,
        unseen: undefined,
        onOpen: () => {},
        onChange: (next: AgentCredentialSelection) => saved.push(next),
        hero: false,
      }),
    ),
  )
  // The credentials picker comes first; the computers picker follows it.
  const click = (selector: string, text?: string) =>
    act(() =>
      (
        [...container.querySelectorAll(selector)].find(
          (el) => text === undefined || el.textContent === text,
        ) as unknown as HTMLElement
      ).click(),
    )

  const chips = () =>
    [...container.querySelectorAll('[data-chip]')].map((chip) => [
      chip.getAttribute('title'),
      chip.textContent,
    ])

  return { saved, chips, click, unmount: () => act(() => root.unmount()) }
}

test('Select all ticks custom MCP servers like every other credential', async () => {
  const { saved, click, unmount } = await render(emptyCredentialAccess())

  await click('button', 'Select all')
  assert.deepEqual(saved.at(-1)?.awsRoleIds, ['role-1'])
  assert.deepEqual(saved.at(-1)?.mcpServerIds, [SERVER_ID])
  await unmount()
})

test('turning All off keeps the custom MCP servers it covered', async () => {
  const { saved, click, unmount } = await render({
    ...emptyCredentialAccess(),
    allCredentials: true,
  })

  await click('[role="switch"]')
  assert.equal(saved.at(-1)?.allCredentials, undefined)
  assert.deepEqual(saved.at(-1)?.mcpServerIds, [SERVER_ID])
  await unmount()
})

test('under All each chip is its icon and says what it covers; a narrowed one counts', async () => {
  const both = await render({ ...emptyCredentialAccess(), allCredentials: true, allDevices: true })

  assert.deepEqual(both.chips(), [
    ['All credentials', ''],
    ['All computers', ''],
  ])
  await both.unmount()

  const narrowed = await render({ ...emptyCredentialAccess(), awsRoleIds: ['role-1'] })

  assert.deepEqual(narrowed.chips()[0], ['Credentials (1/2 selected)', '1'])
  await narrowed.unmount()
})
