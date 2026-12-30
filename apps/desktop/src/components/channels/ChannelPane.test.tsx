import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentConversation } from '../../api'
import type { UserInfo } from '../../types'
import type { RuntimeInstance, RuntimeQuota } from '../../types/runtime'
import type { Composer } from '../agent/panel/Composer'
import type { RuntimeControl } from '../agent/panel/RuntimeSelector'
import type { ComponentProps } from 'react'

type ComposerProps = ComponentProps<typeof Composer>

// What the composer was handed, one entry per render.
const frames: ComposerProps[] = []

mock.module('../agent/panel/Composer', () => ({
  Composer: (props: ComposerProps) => {
    frames.push(props)

    return null
  },
}))

const dom = new Window()
// No request answers during the test: only what is known before the chat loads is drawn.
const neverResponds = () =>
  new Promise<never>(() => {
    /* Unrelated API calls stay pending. */
  })
const triggerQueries: unknown[][] = []
const bypassQueries: unknown[] = []
const renames: unknown[][] = []
const reads: unknown[][] = []
// Conversations a test lets load; every other one stays pending.
const conversations = new Map<string, unknown>()
// Model settings a test lets load, by conversation; every other one stays pending.
const sessionConfigs = new Map<string, unknown>()
const pending = new Proxy(
  {},
  {
    get:
      (_target, key) =>
      (...args: unknown[]) => {
        // Faces in Bot details read the API's address as they draw.
        if (key === 'apiUrlSync') return 'https://api.test'
        if (key === 'agentListTriggers') {
          triggerQueries.push(args)

          return Promise.resolve([])
        }
        if (key === 'agentRenameConversation') {
          renames.push(args)

          return Promise.resolve({ title: args[1] })
        }
        if (key === 'agentMarkConversationRead') {
          reads.push(args)

          return Promise.resolve({ activitySeq: args[1], readSeq: args[1], unread: false })
        }
        if (key === 'agentGetConversation' && conversations.has(args[0] as string))
          return Promise.resolve(conversations.get(args[0] as string))
        if (key === 'agentGetSessionConfig' && sessionConfigs.has(args[0] as string))
          return Promise.resolve(sessionConfigs.get(args[0] as string))
        if (key === 'agentGetAutoModeBypass') {
          bypassQueries.push(args[0])

          return Promise.resolve({ bypass: true })
        }

        return neverResponds()
      },
  },
)

Object.assign(dom, { api: pending })
// happy-dom lays nothing out: the chat is wide enough for its details beside it.
Object.defineProperty(dom.HTMLElement.prototype, 'offsetWidth', { get: () => 1200 })
// The app's modules read browser globals as they load: every one the window has, once.
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  // A chat's new name is announced on the window, which takes only its own events.
  CustomEvent: dom.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { queryClient } = await import('../../lib/query/client')
const { queryKeys } = await import('../../lib/query/keys')
const { api } = await import('../../api')
const { openChannelAtPost } = await import('./postJump')
const { ChannelPane } = await import('./ChannelPane')
const { isBotDetailsOpen, setBotDetailsOpen } = await import('../../lib/botDetailsPanel')
const { RuntimeSelector } = await import('../agent/panel/RuntimeSelector')
const { createRoot } = await import('react-dom/client')

const buttonNamed = (root: Element, name: string) =>
  [...root.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === name)
// A Bot details section: each row's text, and whether it opens anything.
const sectionRows = (panel: Element, title = 'Access') => {
  const section = panel.querySelector(`section[aria-label="${title}"]`)

  assert.ok(section, `Bot details has a ${title} section`)

  return [...section.querySelectorAll('.flex-col.pt-2 > *')].map((node) => ({
    text: node.textContent,
    opens: node.tagName === 'BUTTON',
  }))
}

const row = (fields: Partial<AgentConversation> & { sessionId: string }): AgentConversation => ({
  title: '',
  firstMessage: '',
  messageCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastActiveAt: '2026-01-01T00:00:00.000Z',
  ...fields,
})

test('a listed Bot chat opens with its name, runtime and credentials before it loads', async () => {
  // The sidebar has listed the Bot and its chat; the chat itself has never been opened.
  queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
    row({
      sessionId: 'chat',
      kind: 'channel',
      title: 'Ada',
      faces: [{ id: 'bot', name: 'Ada', agent: {} }],
    }),
    row({
      sessionId: 'bot',
      title: 'Ada',
      isOwner: true,
      agentRuntime: 'claude-code',
      runtimeId: 'runtime-1',
      runtimeLabel: 'Claude Code on a laptop',
      credentialAccess: {
        personalCredentialIds: ['github'],
      } as AgentConversation['credentialAccess'],
      // A Task's sidebar lists these under Changes; Bot details leave them out.
      linkedResources: [
        {
          id: 'issue',
          provider: 'linear',
          title: 'Fix it',
          url: 'https://linear.app/x/issue/X-1',
          state: 'open',
          linkedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    }),
  ])
  let settingsOpened = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChannelPane, {
          teamId: 'team',
          channelId: 'chat',
          user: { id: 'me', name: 'Me' } as UserInfo,
          dockOpen: false,
          onOpenAgentSettings: () => settingsOpened++,
          onOpenSession: () => {},
        }),
      ),
    ),
  )

  // The title bar holds the Bot's name and status, and its details open from the name.
  for (const name of ['Triggers', 'Task', 'Desktop', 'Edit Bot: Ada'])
    assert.equal(buttonNamed(container, name), undefined, `the title bar has no ${name}`)
  const toggle = buttonNamed(container, 'Bot details')

  assert.ok(toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  await act(() => toggle.click())
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  const panel = dom.document.body.querySelector<HTMLElement>('aside[aria-label="Bot details"]')

  assert.ok(panel, 'the Bot details panel opens beside the chat')
  assert.equal(
    buttonNamed(panel, 'Edit Bot'),
    undefined,
    'editing happens on the panel, not in a dialog',
  )
  // The owner's instructions and Triggers are on the panel itself.
  assert.match(panel.textContent ?? '', /Instructions/)
  assert.match(panel.textContent ?? '', /Triggers/)
  assert.ok(panel.querySelector('textarea'), 'instructions are edited in place')
  assert.ok(triggerQueries.length > 0, 'the panel loads this Bot’s triggers')
  assert.equal(
    panel.querySelector('section[aria-label="Changes"]'),
    null,
    'Bot details have no Changes',
  )
  // #3790: what the Bot may use is set here, each row opening its picker or menu.
  assert.deepEqual(sectionRows(panel), [
    { text: 'Credentials0', opens: true },
    { text: 'Computers0', opens: true },
    { text: 'Full Access', opens: true },
  ])
  await act(() =>
    panel.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  )
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'Esc closes the details')
  await act(() => toggle.click())
  assert.ok(frames.length > 0)
  // Every frame, the first one included: a frame without them is the composer jumping.
  for (const frame of frames) {
    assert.equal(frame.placeholder, 'Message Ada')
    assert.equal(frame.runtimeControl?.value?.label, 'Claude Code on a laptop')
    // #4323 undone: the composer only reports on the Bot's agent; Bot details pick it and its model.
    assert.equal(frame.runtimeControl?.statusOnly, true)
    assert.equal(frame.modelSession, undefined)
    // #3790: the Bot's credentials, computers and mode left its chat's composer for Bot details.
    assert.equal(frame.credentialSelector, undefined)
    assert.equal(frame.bypassControl, undefined)
  }
  assert.ok(frames.at(-1)?.runtimeControl?.onSettings)
  frames.at(-1)?.runtimeControl?.onSettings?.()
  assert.equal(settingsOpened, 1)
  // #3298: Bot details edit the Bot's own permission mode, the composer its model.
  assert.deepEqual(bypassQueries, ['bot'], "reads the Bot's permission mode, not its chat's")
  assert.deepEqual(sectionRows(panel, 'Runtime'), [
    { text: 'RuntimeClaude Code on a laptop', opens: true },
  ])

  // The Bot's runtime line is the Task's: a runtime with quota data shows its usage in both.
  const quota: RuntimeQuota = {
    runtimeId: 'runtime-1',
    provider: 'claude-code',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    available: true,
    windows: [{ id: 'five_hour', label: '5-hour', usedPercent: 40, resetsAt: null }],
  }
  const quotas = new Map([['runtime-1', quota]])
  const botControl = frames.at(-1)?.runtimeControl

  assert.ok(botControl)
  const taskControl: RuntimeControl = { value: botControl.value }

  for (const [name, control] of [
    ['Bot', botControl],
    ['Task', taskControl],
  ] as const) {
    const line = dom.document.createElement('div')

    dom.document.body.append(line)
    const lineRoot = createRoot(line as unknown as HTMLElement)

    await act(() =>
      lineRoot.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(RuntimeSelector, { ...control, quotas }),
        ),
      ),
    )
    assert.ok(line.querySelector('[role="progressbar"]'), `${name} composer shows usage`)
    await act(() => lineRoot.unmount())
  }
  await act(() => root.unmount())
  queryClient.clear()
})

// Computer 1's OpenCode, on a Box or on a computer of the user's own.
const boxAgent = (id: string, box: boolean): RuntimeInstance => ({
  id,
  provider: 'opencode',
  label: 'OpenCode in Computer 1',
  status: 'active',
  kind: 'local',
  local: {
    ownerUserId: 'me',
    deviceId: id,
    deviceLabel: 'Computer 1',
    online: true,
    signedIn: true,
    ...(box ? { box: { provider: 'instabox' as const } } : {}),
  },
  createdAt: '2026-01-01T00:00:00.000Z',
})

test("#5562: a Bot on a Box's OpenCode hands its chat the model, for the free credit notice", async () => {
  const GIFT = 'openrouter/deepseek/deepseek-v4.1-flash'

  for (const box of [true, false]) {
    frames.length = 0
    sessionConfigs.set('bot', {
      status: 'ready',
      options: [
        {
          id: 'model',
          name: 'Model',
          kind: 'model',
          currentValue: GIFT,
          options: [{ value: GIFT, name: 'DeepSeek V4.1 Flash' }],
        },
      ],
    })
    queryClient.setQueryData(queryKeys.runtimeInstances('team'), [boxAgent('oc', box)])
    queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
      row({
        sessionId: 'chat',
        kind: 'channel',
        title: 'Newton',
        faces: [{ id: 'bot', name: 'Newton', agent: {} }],
      }),
      row({
        sessionId: 'bot',
        title: 'Newton',
        isOwner: true,
        agentRuntime: 'opencode',
        runtimeId: 'oc',
        runtimeLabel: 'OpenCode in Computer 1',
      }),
    ])
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)

    await act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ChannelPane, {
            teamId: 'team',
            channelId: 'chat',
            user: { id: 'me', name: 'Me' } as UserInfo,
            dockOpen: false,
            onOpenSession: () => {},
          }),
        ),
      ),
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    const control = frames.at(-1)?.runtimeControl

    assert.equal(control?.statusOnly, true)
    // Only a Box's agent spends free credit, so only it names the model it spends it on.
    assert.equal(control?.model, box ? GIFT : undefined)
    await act(() => root.unmount())
    container.remove()
    sessionConfigs.clear()
    queryClient.clear()
  }
})

test("a teammate's Bot chat shows its runtime and access read-only", async () => {
  queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
    row({
      sessionId: 'chat',
      kind: 'channel',
      title: 'Ada',
      faces: [{ id: 'bot', name: 'Ada', agent: {} }],
    }),
    row({ sessionId: 'bot', title: 'Ada', isOwner: false, runtimeId: 'runtime-1' }),
  ])
  frames.length = 0
  bypassQueries.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChannelPane, {
          teamId: 'team',
          channelId: 'chat',
          user: { id: 'me', name: 'Me' } as UserInfo,
          dockOpen: false,
          onOpenSession: () => {},
        }),
      ),
    ),
  )
  // The details stay open from the Bot chat before, and a teammate's Bot has no Edit Bot.
  const panel = dom.document.body.querySelector<HTMLElement>('aside[aria-label="Bot details"]')

  assert.ok(panel, 'the details stay open in the next Bot chat')
  assert.match(panel.textContent, /Ada/)
  assert.equal(buttonNamed(panel, 'Edit Bot'), undefined)
  assert.equal(
    panel.querySelector('textarea'),
    null,
    "a teammate cannot edit the Bot's instructions",
  )
  // #3790: anyone else reads what the Bot may use and its mode, with nothing to open.
  assert.deepEqual(bypassQueries, ['bot'], "reads the Bot's permission mode, not its chat's")
  assert.deepEqual(sectionRows(panel), [
    { text: 'Credentials0', opens: false },
    { text: 'Computers0', opens: false },
    { text: 'Full Access', opens: false },
  ])
  assert.deepEqual(sectionRows(panel, 'Runtime'), [{ text: 'Runtime', opens: false }])
  assert.equal(frames.at(-1)?.runtimeControl, undefined)
  assert.equal(frames.at(-1)?.modelSession, undefined)
  await act(() => root.unmount())
  queryClient.clear()
})

// #3009: a group chat's name in its header renames it in place, for the chat's owner only.
test("a group chat's owner renames it from its header", async () => {
  const group = (isOwner: boolean) =>
    queryClient.setQueryData(queryKeys.channel('team', 'group'), {
      detail: {
        sessionId: 'group',
        kind: 'channel',
        group: true,
        title: 'Launch room',
        isOwner,
        faces: [
          { id: 'richard', name: 'Richard' },
          { id: 'gilfoyle', name: 'Gilfoyle' },
        ],
        messages: [],
      },
      agents: [],
      revision: '1',
    })
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const render = () =>
    act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ChannelPane, {
            teamId: 'team',
            channelId: 'group',
            user: { id: 'me', name: 'Me' } as UserInfo,
            dockOpen: false,
            onOpenSession: () => {},
          }),
        ),
      ),
    )

  queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
    row({ sessionId: 'group', kind: 'channel', title: 'Launch room' }),
  ])
  group(false)
  await render()
  assert.ok(container.textContent.includes('Launch room'))
  assert.equal(buttonNamed(container, 'Rename chat: Launch room'), undefined, 'a member reads it')

  group(true)
  await render()
  const rename = buttonNamed(container, 'Rename chat: Launch room')

  assert.ok(rename, 'its owner renames it from the header')
  await act(() => rename.click())
  const input = dom.document.body.querySelector<HTMLInputElement>('input[aria-label="Name"]')

  assert.ok(input, 'a rename dialog opens')
  assert.ok(dom.document.body.textContent.includes('Rename chat'))
  await act(() => {
    Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'Q4 launch',
    )
    input.dispatchEvent(new dom.Event('input', { bubbles: true }))
  })
  await act(async () => {
    input.form?.requestSubmit()
    await new Promise((resolve) => setTimeout(resolve, 400))
  })
  assert.deepEqual(renames, [['group', 'Q4 launch', 'team']])
  assert.notEqual(
    queryClient.getQueryState(queryKeys.channel('team', 'group'))?.fetchStatus,
    'idle',
    'the chat is read again for its new name',
  )
  assert.equal(
    dom.document.body.querySelector('input[aria-label="Name"]'),
    null,
    'the dialog closes once saved',
  )
  await act(() => root.unmount())
  queryClient.clear()
})

// A new Bot shows cards in its first chat too, while it is still getting started.
for (const botOnboarding of [undefined, 'active'] as const)
  test(`#5272: a Bot chat shows the artifact its Bot made and opens it beside the chat (onboarding: ${botOnboarding})`, async () => {
    queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
      row({
        sessionId: 'cards',
        kind: 'channel',
        faces: [{ id: 'maker', name: 'Ada', agent: {} }],
      }),
      row({ sessionId: 'maker', title: 'Ada', isOwner: true, botOnboarding }),
    ])
    // The chat has loaded: one post from the Bot saying it showed something.
    queryClient.setQueryData(queryKeys.channel('team', 'cards'), {
      detail: {
        ...row({
          sessionId: 'cards',
          kind: 'channel',
          faces: [{ id: 'maker', name: 'Ada', agent: {} }],
        }),
        messages: [
          {
            id: 'post',
            role: 'assistant',
            index: 0,
            createdAt: new Date().toISOString(),
            parts: [{ type: 'text', text: 'Opened it beside the chat.' }],
            metadata: { version: 1, sender: { type: 'agent', id: 'maker', displayName: 'Ada' } },
          },
        ],
      },
      agents: [{ id: 'maker', name: 'Ada', sessionId: 'maker', title: 'Ada', ownerId: 'me' }],
      revision: 'loaded',
    })
    // The Bot's own turn holds the call; its chat only holds what it posted.
    conversations.set('maker', {
      sessionId: 'maker',
      messages: [
        {
          id: 'turn',
          role: 'assistant',
          createdAt: new Date().toISOString(),
          parts: [
            {
              type: 'tool',
              toolCallId: `call-${botOnboarding}`,
              toolName: 'render_artifact',
              state: 'output-available',
              completedAt: Date.now(),
              input: {
                artifactId: `notes-${botOnboarding}`,
                title: 'Launch notes',
                kind: 'markdown',
                content: '# Hi',
              },
              output: 'Shown beside the chat.',
            },
          ],
        },
      ],
    })
    const opened: unknown[][] = []
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)

    await act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ChannelPane, {
            teamId: 'team',
            channelId: 'cards',
            user: { id: 'me', name: 'Me' } as UserInfo,
            dockOpen: false,
            onOpenSession: () => {},
            onOpenNuphosLink: (...args: unknown[]) => {
              opened.push(args)

              return true
            },
          }),
        ),
      ),
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))

    assert.ok(container.textContent.includes('Launch notes'), 'the chat shows the artifact card')
    assert.deepEqual(
      opened.at(-1),
      [`/teams/team/artifacts/notes-${botOnboarding}`, false],
      'the artifact opens beside the chat, as in a Task',
    )
    // A Bot that shows a card after its post: the chat reads again when the Bot's turns change.
    conversations.set('maker', {
      sessionId: 'maker',
      messages: [
        {
          id: 'later',
          role: 'assistant',
          createdAt: new Date().toISOString(),
          parts: [
            {
              type: 'tool',
              toolCallId: `call-later-${botOnboarding}`,
              toolName: 'render_artifact',
              state: 'output-available',
              completedAt: Date.now(),
              input: {
                artifactId: `later-${botOnboarding}`,
                title: 'Release notes',
                kind: 'markdown',
                content: '# Hi',
              },
              output: 'Shown beside the chat.',
            },
          ],
        },
      ],
    })
    await act(() => {
      queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
        row({
          sessionId: 'cards',
          kind: 'channel',
          faces: [{ id: 'maker', name: 'Ada', agent: {} }],
        }),
        row({
          sessionId: 'maker',
          title: 'Ada',
          isOwner: true,
          botOnboarding,
          transcriptUpdatedAt: 'later',
        }),
      ])
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    assert.ok(
      container.textContent.includes('Release notes'),
      'a card shown after the post appears too',
    )
    // #5660: its owner can open the Bot's Task while it is getting started too.
    const toggle = buttonNamed(container, 'Bot details')

    assert.ok(toggle)
    if (toggle.getAttribute('aria-expanded') === 'false') await act(() => toggle.click())
    const panel = dom.document.body.querySelector('aside[aria-label="Bot details"]')

    assert.ok(
      [...(panel?.querySelectorAll('button') ?? [])].some(
        (button) => button.getAttribute('title') === 'Open session',
      ),
      "Bot details offer the Bot's Task",
    )
    await act(() => root.unmount())
    container.remove()
  })

// #5969: the backend asks a Bot's questions in its owner's chat with it, named or not.
test("a named chat the backend asks a Bot's questions in shows its question card", async () => {
  const chat = (questionsBotId?: string) =>
    queryClient.setQueryData(queryKeys.channel('team', 'cto'), {
      detail: {
        sessionId: 'cto',
        kind: 'channel',
        group: true,
        title: 'CTO',
        isOwner: true,
        faces: [{ id: 'cto-bot', name: 'CTO Bot', agent: { provider: 'claude' } }],
        messages: [],
        ...(questionsBotId ? { questionsBotId } : {}),
      },
      agents: [],
      revision: '1',
    })

  queryClient.setQueryData(queryKeys.inbox('team'), [
    row({
      sessionId: 'cto-bot',
      title: 'CTO Bot',
      canManage: true,
      inputRequests: [
        {
          id: 'q-cto',
          category: 'preference',
          question: 'Which release train should ship first?',
          options: ['Mobile', 'Desktop'],
          status: 'open',
          askedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    } as Partial<AgentConversation> & { sessionId: string }),
  ])
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const render = () =>
    act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ChannelPane, {
            teamId: 'team',
            channelId: 'cto',
            user: { id: 'me', name: 'Me' } as UserInfo,
            dockOpen: false,
            onOpenSession: () => {},
          }),
        ),
      ),
    )
  const asked = () => container.textContent.includes('Which release train should ship first?')

  chat()
  await render()
  assert.equal(asked(), false, 'a named chat the questions skip shows none')
  chat('cto-bot')
  await render()
  assert.ok(asked(), "the Bot's question shows where the backend asks it")
  await act(() => root.unmount())
  container.remove()
})

test("a Bot's name and face in a group chat open its details, and a second Bot's replace them", async () => {
  const post = (id: string, name: string) => ({
    id: `post-${id}`,
    role: 'user',
    parts: [{ type: 'text', text: 'Hello' }],
    createdAt: '2026-01-01T00:00:00.000Z',
    metadata: {
      version: 1,
      sender: { type: 'agent', id, displayName: name, agentRuntime: 'claude-code' },
      source: 'agent.thread',
      sourceSessionId: id,
      sentAt: '2026-01-01T00:00:00.000Z',
    },
  })

  queryClient.setQueryData(queryKeys.channel('team', 'mixed'), {
    detail: {
      sessionId: 'mixed',
      kind: 'channel',
      group: true,
      title: 'Launch room',
      isOwner: true,
      faces: [
        { id: 'ada', name: 'Ada', agent: {} },
        { id: 'bo', name: 'Bo', agent: {} },
      ],
      messages: [post('ada', 'Ada'), post('bo', 'Bo')],
    },
    agents: [
      { sessionId: 'ada', title: 'Ada', ownerId: 'me' },
      { sessionId: 'bo', title: 'Bo', ownerId: 'someone' },
    ],
    revision: '1',
  })
  queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
    row({ sessionId: 'mixed', kind: 'channel', title: 'Launch room' }),
  ])
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChannelPane, {
          teamId: 'team',
          channelId: 'mixed',
          user: { id: 'me', name: 'Me' } as UserInfo,
          dockOpen: false,
          onOpenSession: () => {},
        }),
      ),
    ),
  )
  const panel = () => dom.document.body.querySelector('aside[aria-label="Bot details"]')
  const nameOf = (bot: string) =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === bot)

  assert.equal(panel(), null)
  await act(() => nameOf('Ada')?.click())
  assert.ok(panel(), "Ada's name opens her details beside the group chat")
  assert.ok(panel()?.textContent.includes('Ada'))
  await act(() => nameOf('Bo')?.click())
  assert.ok(panel()?.textContent.includes('Bo'), "a teammate's Bot opens too, in place of Ada's")
  assert.ok(
    ![...(panel()?.querySelectorAll('button') ?? [])].some((b) => b.textContent === 'Task'),
    "a teammate's Bot has no Task to open",
  )
  await act(() => nameOf('Ada')?.click())
  assert.ok(
    [...(panel()?.querySelectorAll('button') ?? [])].some((b) => b.textContent === 'Task'),
    'the owner can open their own Bot from a group chat',
  )
  await act(() => setBotDetailsOpen('ada', false))
  assert.equal(isBotDetailsOpen('ada'), false)
  await act(() => nameOf('Ada')?.click())
  assert.equal(isBotDetailsOpen('ada'), true, 'naming the same Bot again reopens it')
})

test("a Bot's name in its own chat opens its details, whichever Task the post came through", async () => {
  queryClient.setQueryData(queryKeys.channel('team', 'own'), {
    detail: {
      sessionId: 'own',
      kind: 'channel',
      title: 'Ada',
      isOwner: true,
      faces: [{ id: 'ada', name: 'Ada', agent: {} }],
      messages: [
        {
          id: 'post-task',
          role: 'user',
          parts: [{ type: 'text', text: 'Done' }],
          createdAt: '2026-01-01T00:00:00.000Z',
          metadata: {
            version: 1,
            sender: { type: 'agent', id: 'ada', displayName: 'Ada' },
            source: 'agent.thread',
            sourceSessionId: 'a-task-under-ada',
            sentAt: '2026-01-01T00:00:00.000Z',
          },
        },
      ],
    },
    agents: [{ sessionId: 'ada', title: 'Ada', ownerId: 'me' }],
    revision: '1',
  })
  queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
    row({
      sessionId: 'own',
      kind: 'channel',
      title: 'Ada',
      faces: [{ id: 'ada', name: 'Ada', agent: {} }],
    }),
  ])
  setBotDetailsOpen('ada', false)
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChannelPane, {
          teamId: 'team',
          channelId: 'own',
          user: { id: 'me', name: 'Me' } as UserInfo,
          dockOpen: false,
          onOpenSession: () => {},
        }),
      ),
    ),
  )
  const name = [...container.querySelectorAll('[data-post-id] button')].find(
    (b) => b.textContent === 'Ada',
  ) as HTMLElement | undefined

  assert.ok(name, "the Bot's name is a button in its own chat")
  assert.equal(isBotDetailsOpen('ada'), false)
  await act(() => name.click())
  assert.equal(isBotDetailsOpen('ada'), true)
})

test("#6996: a Task just made a Bot leads its empty chat back to the Task's messages", async () => {
  const made = '2026-12-14T02:00:00.000Z'
  const face = { id: 'helper', name: 'Helper', agent: { provider: 'claude' as const } }

  queryClient.setQueryData<AgentConversation[]>(queryKeys.agentSessions('team'), [
    row({
      sessionId: 'helper-chat',
      kind: 'channel',
      title: 'Helper',
      faces: [face],
      createdAt: made,
    }),
    // The Task's messages came first; its naming turn then ran after the chat was made.
    row({
      sessionId: 'helper',
      title: 'Helper',
      isOwner: true,
      messageCount: 6,
      createdAt: '2026-12-13T09:00:00.000Z',
      lastActiveAt: '2026-12-14T02:00:05.000Z',
    }),
  ])
  queryClient.setQueryData(queryKeys.channel('team', 'helper-chat'), {
    detail: {
      sessionId: 'helper-chat',
      kind: 'channel',
      title: 'Helper',
      isOwner: true,
      faces: [face],
      messages: [],
    },
    agents: [{ ...face, sessionId: 'helper', title: 'Helper', ownerId: 'me' }],
    revision: '1',
  })
  const opened: string[] = []
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChannelPane, {
          teamId: 'team',
          channelId: 'helper-chat',
          user: { id: 'me', name: 'Me' } as UserInfo,
          dockOpen: false,
          onOpenSession: (id: string) => opened.push(id),
        }),
      ),
    ),
  )
  const link = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'See earlier messages with Helper',
  )

  assert.ok(link, 'the empty chat links to the earlier messages')
  await act(() => link.click())
  assert.deepEqual(opened, ['helper'], "the link opens the Bot's own Task")
  await act(() => root.unmount())
  container.remove()
})

// #8810 review: opening a mention marked everything below it read.
test('a group chat opened at an older post is marked read once its newest post is reached', async () => {
  const post = (id: string) => ({
    id,
    role: 'user',
    parts: [{ type: 'text', text: 'Hello' }],
    createdAt: '2026-01-01T00:00:00.000Z',
    metadata: {
      version: 1,
      sender: { type: 'user', id: 'jo', displayName: 'Jo' },
      source: 'nuphos',
      sentAt: '2026-01-01T00:00:00.000Z',
    },
  })
  const detail = {
    sessionId: 'unread-group',
    teamId: 'team',
    kind: 'channel',
    group: true,
    title: 'Launch room',
    isOwner: true,
    faces: [],
    messages: [post('older-mention'), post('newest-post')],
    // What the backend counts: a turn the viewer has not read.
    activitySeq: 2,
    readSeq: 1,
  }

  conversations.set('unread-group', detail)
  queryClient.setQueryData(queryKeys.channel('team', 'unread-group'), {
    // Read as the app reads it, which is what records the turns a view of it can show.
    detail: await api.agentGetConversation('unread-group', 'team'),
    agents: [],
    revision: '1',
  })
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const draw = (visible: boolean) =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(ChannelPane, {
          teamId: 'team',
          channelId: 'unread-group',
          user: { id: 'me', name: 'Me' } as UserInfo,
          dockOpen: false,
          visible,
          onOpenSession: () => {},
        }),
      ),
    )
  // The chat's read, the jump's frame and React's draws after them.
  const settled = () => new Promise((resolve) => setTimeout(resolve, 50))
  const mine = () => reads.filter(([id]) => id === 'unread-group')

  // As the main pane keeps a chat: there already, behind the Inbox the mention is opened from.
  await act(async () => {
    draw(false)
    await settled()
  })
  const mention = container.querySelector('[data-post-id="older-mention"]')
  const scroller = mention?.closest('.overflow-y-auto')

  assert.ok(mention && scroller, 'the mention is drawn in the chat')
  assert.ok(scroller.querySelector('[data-post-id="newest-post"]'), 'the newest post is drawn too')
  // 10,000px of posts in a 1,000px view, at its bottom as a chat opens, the mention near its top.
  Object.defineProperties(scroller, {
    scrollHeight: { value: 10_000 },
    clientHeight: { value: 1_000 },
  })
  const scrollTo = (top: number) => {
    scroller.scrollTop = top
    scroller.dispatchEvent(new dom.Event('scroll'))
  }

  scrollTo(9_000)
  mention.scrollIntoView = () => scrollTo(100)
  assert.deepEqual(mine(), [], 'nothing is read behind another page')
  await act(async () => {
    openChannelAtPost('unread-group', 'older-mention')
    draw(true)
    await settled()
  })
  assert.equal(scroller.scrollTop, 100, 'the chat is at the mention')
  assert.equal(document.visibilityState, 'visible')
  assert.ok(document.hasFocus(), 'in the window the viewer is using')
  assert.deepEqual(mine(), [], 'the posts below the mention have not been on screen')
  await act(async () => {
    scrollTo(9_000)
    await settled()
  })
  assert.deepEqual(mine(), [['unread-group', 2, 'team']], 'read once, up to the newest turn')
  await act(() => root.unmount())
  container.remove()
  conversations.delete('unread-group')
})
