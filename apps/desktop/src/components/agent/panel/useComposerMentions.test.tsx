import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, createRef } from 'react'

const reads = { members: 0, chats: 0 }

mock.module('../../../api.ts', () => ({
  api: {
    atlasListTeamMembers: async () => {
      reads.members++

      return [{ id: 'u1', name: 'Alice Chen', username: 'alice', email: 'alice@example.test' }]
    },
    agentGetConversationParticipants: async () => ({
      participants: [{ id: 'u1' }, { id: 'u2' }],
    }),
    agentListConversations: async (_teamId: string, options: { scope: string; kind?: string }) => {
      if (options.scope === 'mine' && !options.kind) reads.chats++

      return {
        conversations:
          options.scope === 'mine' && !options.kind
            ? [
                { sessionId: 'here', title: 'This chat', firstMessage: '', lastActiveAt: '' },
                { sessionId: 's1', title: 'Deploy agent', firstMessage: '', lastActiveAt: '' },
              ]
            : [],
      }
    },
  },
}))

// The menu as plain rows: what it is given to show, and nothing else.
mock.module('./composerMentionOptions', () => ({
  MentionPicker: ({ options }: { options: { kind: string; [key: string]: unknown }[] }) =>
    createElement(
      'ul',
      null,
      options.map((option, index) =>
        createElement(
          'li',
          { key: index },
          option.kind === 'member'
            ? (option.member as { name: string }).name
            : option.kind === 'device'
              ? (option.device as { label: string }).label
              : (option.session as { title: string }).title,
        ),
      ),
    ),
}))

mock.module('../../ui/alert-dialog', () => ({ AppAlertDialog: () => null }))
mock.module('../ComputerUseConfirm', () => ({ ComputerUseConfirm: () => null }))

// In short steps: React renders what the reads bring only as each `act` ends.
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= 50)
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

/** Mounts the composer's @ menu over `scope` and hands `check` a way to type into it. */
async function inComposer(
  scope: Parameters<typeof import('./useComposerMentions').useComposerMentions>[2],
  check: (
    type: (text: string) => Promise<string>,
    press: (key: string) => Promise<boolean>,
  ) => Promise<void>,
) {
  const dom = new Window()
  const values = {
    window: dom,
    navigator: dom.navigator,
    document: dom.document,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  // After the window: the query library decides at import whether it runs on a server.
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const { useComposerMentions } = await import('./useComposerMentions')
  const { createRoot } = await import('react-dom/client')
  const document = dom.document as unknown as Document
  const container = document.createElement('div')
  const editor = document.createElement('div')

  document.body.append(container, editor)
  const editorRef = createRef<HTMLDivElement>() as { current: HTMLDivElement | null }

  editorRef.current = editor
  let onInput = () => {}
  let onKeyDown!: (e: never) => boolean
  const Probe = () => {
    const mentions = useComposerMentions(editorRef, () => {}, scope, {
      options: { devices: [{ deviceId: 'd1', label: 'Build box', platform: 'linux' }] },
      value: { deviceIds: [] },
      onChange: () => {},
    } as never)

    onInput = mentions.onInput
    onKeyDown = mentions.onKeyDown

    return mentions.ui
  }
  /** Types `text` into the composer, caret at its end. */
  const type = async (text: string) => {
    // Typing keeps the editor's text node, which is how Escape remembers its `@`.
    if (editor.firstChild) (editor.firstChild as Text).data = text
    else editor.textContent = text
    const node = editor.firstChild as Text

    window.getSelection()?.collapse(node, text.length)
    await act(async () => onInput())

    return document.body.textContent ?? ''
  }
  /** Presses `key` in the composer; true when the menu took it. */
  const press = async (key: string) => {
    let taken = false

    await act(async () => {
      taken = onKeyDown({ key, nativeEvent: {}, preventDefault: () => {} } as never)
    })

    return taken
  }
  const root = createRoot(container)

  try {
    await act(() =>
      root.render(
        createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)),
      ),
    )
    // The composer reads what the menu offers as it opens, before any @.
    await wait(200)
    await check(type, press)
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
  }
}

test('every @ shows people, computers and chats at once, filtered without another read', async () => {
  await inComposer({ teamId: 'team', sessionId: 'here' }, async (type) => {
    const before = { ...reads }
    // The very render that answers the keystroke has every section.
    const menu = await type('@')

    assert.match(menu, /Alice Chen/)
    assert.match(menu, /Build box/)
    assert.match(menu, /Deploy agent/)
    assert.doesNotMatch(menu, /This chat/, 'the chat being written in is not offered')

    const filtered = await type('@dep')

    assert.match(filtered, /Deploy agent/)
    assert.doesNotMatch(filtered, /Alice Chen/)
    await wait(200)
    assert.deepEqual(reads, before, 'typing reads nothing more')
  })
})

test("a group's own agents are offered, found by name even with an apostrophe", async () => {
  // Another member's Bot: in the group, but not in the viewer's own chats.
  const agents = [{ sessionId: 'b1', title: "Pan's Engineer", ownerId: 'u2' }]

  await inComposer(
    { teamId: 'team', sessionId: 'group', only: { agents, selfId: 'u1' } },
    async (type) => {
      assert.match(await type('@'), /Pan's Engineer/)
      assert.match(await type("@Pan's"), /Pan's Engineer/)
    },
  )
})

test('a space narrows the menu, Enter after it sends and Escape keeps it closed', async () => {
  await inComposer({ teamId: 'team', sessionId: 'here' }, async (type, press) => {
    assert.match(await type('@Deploy ag'), /Deploy agent/)
    assert.doesNotMatch(await type('@Deploy the docs'), /Deploy agent/)

    assert.match(await type('@Deploy '), /Deploy agent/)
    assert.equal(await press('Enter'), false, 'nothing is picked right after a space')

    await type('@Dep')
    assert.equal(await press('Escape'), true)
    assert.doesNotMatch(await type('@Deploy'), /Deploy agent/, 'the same @ stays closed')
    assert.match(await type('and @Deploy'), /Deploy agent/, 'another @ opens the menu')
  })
})

test('Tab right after a space picks the first match instead of leaving the composer', async () => {
  await inComposer({ teamId: 'team', sessionId: 'here' }, async (type, press) => {
    assert.match(await type('@Deploy '), /Deploy agent/)
    assert.equal(await press('Tab'), true, 'the menu takes Tab')
    assert.doesNotMatch(document.body.textContent ?? '', /@Deploy/, 'the query became the mention')
  })
})
