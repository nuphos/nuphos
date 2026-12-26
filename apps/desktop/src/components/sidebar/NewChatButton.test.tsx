import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { locale } from '../../i18n'

import type { RuntimeInstance } from '../../types/runtime'
import type { ReactNode } from 'react'

let runtime: RuntimeInstance | null = null
let options: RuntimeInstance[] = []
const created: unknown[] = []
const groups: unknown[][] = []
const introductions: string[] = []

mock.module('../agent/panel/useNewConversationRuntime', () => ({
  useNewConversationRuntime: () => ({
    newConversationRuntime: runtime,
    runtimeInstances: options,
    runtimeInstancesLoading: false,
    runtimeInstancesError: null,
    runtimeQuotas: new Map(),
  }),
}))
// The Runtime field as one button per runtime, the shown one marked.
mock.module('../agent/panel/RuntimeSelector', () => ({
  RuntimeSelector: ({
    value,
    options: list = [],
    onSelect,
  }: {
    value: RuntimeInstance | null
    options?: RuntimeInstance[]
    onSelect?: (id: string) => void
  }) =>
    createElement(
      'div',
      { 'data-runtime-shown': value?.id ?? '' },
      list.map((one) =>
        createElement(
          'button',
          {
            type: 'button',
            key: one.id,
            'data-runtime': one.id,
            onClick: () => onSelect?.(one.id),
          },
          one.label,
        ),
      ),
    ),
}))
mock.module('../../api', () => ({
  api: {
    agentStartBotOnboarding: (botId: string) => {
      introductions.push(botId)

      return Promise.resolve()
    },
    agentCreateBot: (_team: string, bot: unknown) => {
      created.push(bot)

      return Promise.resolve({ sessionId: 'made-bot' })
    },
    atlasListTeamMembers: () => Promise.resolve([]),
    agentCreateChannel: (team: string, group?: boolean) => {
      groups.push([team, group])

      return Promise.resolve({ sessionId: 'made-group' })
    },
  },
}))
mock.module('../channels/channelKind', () => ({ markChannel: () => {} }))
// The menu as plain elements, as Modal is below: its items are always rendered.
mock.module('../ui/menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuTrigger: ({ children, ...props }: { children: ReactNode }) =>
    createElement('button', { type: 'button', ...props }, children),
  MenuContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
    createElement('div', { role: 'menuitem', onClick }, children),
}))
mock.module('../../lib/agentAvatarChoices', () => ({ receiveAgentAvatars: () => {} }))
mock.module('../ui/toast', () => ({ toast: { apiError: () => {} } }))
mock.module('../channels/botChannel', () => ({
  createBotChannel: () => Promise.resolve('made-chat'),
  openChatWithBot: () => Promise.resolve('made-dm'),
}))
// The select itself is covered by BotPersonaField.test; here buttons stand in for its options.
mock.module('../agent/BotPersonaField', () => ({
  BotPersonaField: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
    createElement(
      'div',
      null,
      ['gentle', 'cheeky'].map((persona) =>
        createElement('button', {
          key: persona,
          type: 'button',
          'data-persona': persona,
          'aria-checked': String(persona === value),
          onClick: () => onChange(persona),
        }),
      ),
    ),
}))
mock.module('../agent/useTeamDirectory', () => ({ useTeamDirectory: () => [] }))
mock.module('../channels/BotImportDialog', () => ({ BotImportDialog: () => null }))
mock.module('../channels/BotTemplateDialog', () => ({ BotTemplateDialog: () => null }))
mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))
mock.module('../agent/TeammatePicker', () => ({ TeammatePicker: () => null }))
mock.module('./PublicBotsDialog', () => ({ PublicBotsDialog: () => null }))
mock.module('../Modal', () => ({
  Modal: ({ children, title }: { children: ReactNode; title: string }) =>
    createElement('div', { 'data-modal': title }, children),
}))
mock.module('../../views/onboarding/setup/LocalAgentsStep', () => ({
  LocalAgentSetupCards: () => createElement('div', null, 'Connect an agent here'),
}))
mock.module('../agent/BotAvatarImage', () => ({ BotAvatarImage: () => createElement('img') }))
mock.module('../agent/AgentAvatarGrid', () => ({
  AgentAvatarGrid: ({ onChange }: { onChange: (file: string) => void }) =>
    createElement(
      'button',
      { type: 'button', 'data-pick-avatar': true, onClick: () => onChange('03-mona-lisa.svg') },
      'Avatar',
    ),
}))

const { NewChatButton } = await import('./NewChatButton')

test('connect before creating, preserving the name and avatar when returning to the form', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const opened: string[] = []
  const render = () =>
    act(() =>
      root.render(
        createElement(NewChatButton, {
          teamId: 'team',
          onCreated: (id) => opened.push(id),
        }),
      ),
    )
  const click = async (selector: string) =>
    act(() => (container.querySelector(selector) as unknown as HTMLElement).click())
  // "+" opens a menu of New Bot and New Group Chat.
  const pick = async (label: string) => {
    const item = [...container.querySelectorAll('[role="menuitem"]')].find((one) =>
      one.textContent?.includes(label),
    ) as unknown as HTMLElement

    await act(() => item.click())
  }
  const submit = async () =>
    act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
    })

  try {
    await render()
    await pick('New Bot')
    const input = container.querySelector('input')!
    const form = container.querySelector('form')!

    await act(() => {
      Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'Helper',
      )
      input.dispatchEvent(new dom.Event('input', { bubbles: true }))
    })
    // The face is picked in a dialog opened from the avatar.
    await click('button[aria-label="Change avatar"]')
    await click('[data-pick-avatar]')
    await submit()
    assert.equal(created.length, 0, 'no Bot shell is created before an agent exists')
    assert.ok(container.querySelector('[data-modal="Connect a runtime"]'))
    assert.ok(form.closest('[hidden]'))
    const back = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Back',
    )!

    await act(() => back.click())
    assert.equal(container.querySelector('form'), form, 'the draft form remains mounted')
    assert.equal(container.querySelector('input')!.value, 'Helper')
    runtime = {
      id: 'ready-runtime',
      provider: 'codex',
      label: 'Codex',
      kind: 'development',
      status: 'active',
      createdAt: '',
    }
    const other: RuntimeInstance = {
      ...runtime,
      id: 'other-runtime',
      provider: 'claude-code',
      label: 'Claude Code',
    }

    options = [runtime, other]
    await render()
    // The field starts on the runtime a new chat would use; picking another moves only this Bot.
    assert.equal(
      container.querySelector('[data-runtime-shown]')!.getAttribute('data-runtime-shown'),
      'ready-runtime',
    )
    await click('[data-runtime="other-runtime"]')
    assert.equal(
      container.querySelector('[data-runtime-shown]')!.getAttribute('data-runtime-shown'),
      'other-runtime',
    )
    // A new Bot starts gentle; picking Cheeky sends that instead.
    assert.equal(
      container.querySelector('[data-persona][aria-checked="true"]')!.getAttribute('data-persona'),
      'gentle',
    )
    await click('[data-persona="cheeky"]')
    await submit()
    assert.deepEqual(created, [
      {
        onboarding: true,
        locale,
        title: 'Helper',
        public: false,
        persona: 'cheeky',
        avatar: '03-mona-lisa',
        runtimeId: 'other-runtime',
        agentRuntime: 'claude-code',
        runtimeLabel: 'Claude Code',
      },
    ])
    assert.deepEqual(opened, ['made-chat'])
    // New Group Chat only opens its dialog: nothing exists until Create.
    await pick('New Group Chat')
    await act(async () => {})
    assert.deepEqual(groups, [])
    assert.ok(container.querySelector('[data-modal="New Group Chat"]'))
    assert.deepEqual(opened, ['made-chat'])
    assert.deepEqual(introductions, ['made-bot'])
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    mock.restore()
  }
})
