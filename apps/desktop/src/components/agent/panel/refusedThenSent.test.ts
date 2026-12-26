import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { DispatchTurnCtx } from './dispatchTurn.ts'
import type { Tab } from './model.ts'
import type { TransferUploadPart } from './parts.ts'
import type { StartChatCtx } from './startChat.ts'

/** The message ids each send carried to the server. */
const sent: string[][] = []

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    addEventListener: () => {},
    api: {
      agentStart: (args: { messages: { id: string }[] }) => {
        sent.push(args.messages.map((message) => message.id))

        return Promise.resolve()
      },
    },
  },
})
mock.module('../../../architecture/activeDiagram.ts', {
  namedExports: { getActiveDiagramId: () => null },
})
mock.module('../../../lib/analytics.ts', {
  namedExports: { track: () => {}, trackError: () => {} },
})
mock.module('./credentialAccess.ts', {
  namedExports: { credentialSelectionSignature: JSON.stringify },
})
mock.module('../../ui/toast.ts', { namedExports: { toast: { apiError: () => {} } } })
mock.module('../../../api.ts', {
  namedExports: {
    api: { fileTransferUpload: () => Promise.resolve({ groupId: 'g1', files: [] }) },
    isNetworkError: () => false,
  },
})
const { runDispatchTurn } = await import('./dispatchTurn.ts')
const { runStartChatWith } = await import('./startChat.ts')
const { waitingMessages } = await import('./queuedAutoSend.ts')

function open(tab?: Partial<Tab>) {
  let tabs = tab ? [{ id: 'tab', sessionId: 's1', messages: [], ...tab } as unknown as Tab] : []
  const ctx = {
    credentialAccessRef: { current: new Map() },
    kubeContextRef: { current: null },
    lastCredentialSyncedRef: { current: new Map() },
    newConversationCredentialAccess: {},
    newConversationRuntime: { id: 'r1', provider: 'codex', label: 'Codex', status: 'active' },
    newConversationSessionConfig: {},
    sendableCredentialAccess: (access: unknown) => access,
    setActiveId: () => {},
    setBypassBySession: () => {},
    setTabs: (update: Tab[] | ((prev: Tab[]) => Tab[])) => {
      tabs = typeof update === 'function' ? update(tabs) : update
    },
    stoppedRunIdsRef: { current: new Set() },
    syncTranscriptNow: () => {},
    tabsRef: {
      get current() {
        return tabs
      },
    },
    teamId: 'team',
    uploadingTabsRef: { current: new Set() },
    urlRef: { current: undefined },
  } as unknown as DispatchTurnCtx & StartChatCtx

  return {
    ctx,
    tab: () => tabs[0]!,
    send: (text: string, files: string[] = []) => runDispatchTurn(ctx, tabs[0]!.id, text, files),
    /** How the last send ended, as the stream events leave the tab. */
    ends: (over: Partial<Tab>) => {
      tabs = [{ ...tabs[0]!, streaming: false, streamId: null, ...over }]
    },
  }
}

const shown = (tab: Tab) =>
  tab.messages.map((m) => m.parts.map((p) => (p.type === 'text' ? p.text : p.type)).join(' '))
const kept = (tab: Tab) => waitingMessages(tab).map((i) => [i.text, i.filePaths, i.failed])

test('a refused message is kept with the reason when the next one is sent', async () => {
  const chat = open({})

  await chat.send('first')
  chat.ends({ error: 'Message is too large' })
  await chat.send('second')

  assert.deepEqual(kept(chat.tab()), [['first', [], 'Message is too large']])
  assert.deepEqual(shown(chat.tab()), ['second'])
  // The server never took the first, so the second does not go out as if it had.
  assert.equal(sent.at(-1)!.length, 1)
})

test('messages refused one after the other are all kept, in order', async () => {
  const chat = open({})

  await chat.send('first')
  chat.ends({ error: 'Message is too large' })
  await chat.send('second')
  chat.ends({ agentSetupRequired: { message: 'Sign the agent in first' } })
  await chat.send('third', ['/logs.txt'])

  assert.deepEqual(kept(chat.tab()), [
    ['first', [], 'Message is too large'],
    ['second', [], 'Sign the agent in first'],
  ])
  assert.deepEqual(shown(chat.tab()), ['third transfer-upload'])
})

test("a new chat's refused first message is kept with its files", async () => {
  const chat = open()
  const upload = Promise.resolve({ type: 'transfer-upload' } as TransferUploadPart)

  runStartChatWith(chat.ctx, 'read this', undefined, {
    filePaths: ['/logs.txt'],
    run: () => upload,
  })
  await new Promise((resolve) => setImmediate(resolve))
  chat.ends({ error: 'Message is too large' })
  await chat.send('second')

  assert.deepEqual(kept(chat.tab()), [['read this', ['/logs.txt'], 'Message is too large']])
  assert.deepEqual(shown(chat.tab()), ['second'])
})

test('a message whose turn started stays in the chat', async () => {
  for (const over of [{ error: 'Connection lost', connected: true }, { error: null }]) {
    const chat = open({})

    await chat.send('first')
    chat.ends(over)
    await chat.send('second')

    assert.deepEqual(kept(chat.tab()), [])
    assert.deepEqual(shown(chat.tab()), ['first', 'second'])
  }
})
