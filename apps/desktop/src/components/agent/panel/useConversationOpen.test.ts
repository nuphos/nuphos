import assert from 'node:assert/strict'
import { before, beforeEach, mock, test } from 'node:test'

import type { Tab } from './model.ts'

const identity = (value: unknown) => value
let uploads: {
  sessionId: string
  messages: unknown[]
  import: boolean
  workspace?: { kind: 'folder'; path: string }
  permissionMode?: 'auto' | 'bypass'
}[] = []
let links: string[][] = []
let calls: string[] = []
let cancel: () => Promise<{ ok: boolean; status: string }> = async () => ({
  ok: true,
  status: 'requested',
})
let tabs: Tab[] = []
let errors: string[] = []
let bypassBySession: Record<string, boolean> = {}
let sourceDetail: Record<string, unknown> = {}
let sourceBypassFetch: () => Promise<{ enabled: boolean; bypass: boolean }> = async () => ({
  enabled: true,
  bypass: false,
})
let bypassFetchCount = 0
let persist: () => Promise<void> = () => Promise.resolve()
let link: () => Promise<void> = () => Promise.resolve()
let fork: (source: string, edit?: { messageId: string; text: string }) => Promise<void>
let sourceMessages = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }]
let sequence = 0

before(async () => {
  mock.module('react', {
    namedExports: {
      createContext: () => null,
      useCallback: identity,
      useEffect: () => null,
      useRef: (current: unknown) => ({ current }),
    },
  })
  mock.module('../../../api.ts', {
    namedExports: {
      api: {
        agentGetConversation: async () => ({
          title: 'Source chat',
          messages: sourceMessages,
          runtimeId: 'source-runtime',
          ...sourceDetail,
        }),
        agentGetAutoModeBypass: async () => {
          bypassFetchCount += 1

          return await sourceBypassFetch()
        },
        agentCancelRuntime: async (...args: string[]) => {
          calls.push(`cancel:${args.join(':')}`)

          return await cancel()
        },
        agentSyncConversationTranscript: async (args: (typeof uploads)[number]) => {
          calls.push('store')
          uploads.push(args)
          await persist()
        },
        agentRecordFork: async (...args: string[]) => {
          links.push(args)
          await link()
        },
      },
    },
  })
  mock.module('../../../lib/agentAvatarChoices.ts', {
    namedExports: { agentAvatarPick: () => {} },
  })
  mock.module('../../../i18n/index.ts', { namedExports: { t: identity } })
  mock.module('../../ui/toast.ts', {
    namedExports: {
      toast: {
        apiError: (title: string) => errors.push(title),
        error: (title: string) => errors.push(title),
      },
    },
  })
  mock.module('./clientTools.ts', { namedExports: { finalizeIncompleteTools: identity } })
  mock.module('./constants.ts', { namedExports: { EMPTY_CREDENTIAL_ACCESS: {} } })
  mock.module('./credentialAccess.ts', {
    namedExports: {
      normalizeCredentialAccess: identity,
      credentialOptionsCount: () => 0,
      defaultCredentialAccess: () => ({}),
      credentialSelectionSignature: JSON.stringify,
    },
  })
  mock.module('./dispatchTurn.ts', { namedExports: { forkImport: () => null } })
  mock.module('./forkStored.ts', { namedExports: { afterForkStored: () => Promise.resolve() } })
  mock.module('./loadEarlierMessages.ts', { namedExports: { runLoadEarlierMessages: () => null } })
  mock.module('./openConversation.ts', { namedExports: { runOpenConversation: () => null } })
  mock.module('./persistence.ts', { namedExports: { fromPersistedMessages: identity } })
  mock.module('./stall.ts', {
    namedExports: { INTERRUPTED_TOOL_MESSAGE: '', uid: () => `id-${++sequence}` },
  })
  mock.module('./timelineEvents.ts', { namedExports: { announceTimelineChange: () => null } })
})

beforeEach(async () => {
  uploads = []
  links = []
  calls = []
  cancel = async () => ({ ok: true, status: 'requested' })
  errors = []
  bypassBySession = {}
  sourceDetail = {}
  sourceBypassFetch = async () => ({ enabled: true, bypass: false })
  bypassFetchCount = 0
  sequence = 0
  tabs = [{ id: 'source-tab', sessionId: 'source' } as Tab]
  persist = () => Promise.resolve()
  link = () => Promise.resolve()
  sourceMessages = [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }]
  const { useConversationOpen } = await import('./useConversationOpen.ts')

  fork = useConversationOpen({
    teamId: 'team',
    credentialOptions: null,
    bypassBySession,
    setBypassBySession: (
      next: Record<string, boolean> | ((prev: Record<string, boolean>) => Record<string, boolean>),
    ) => {
      bypassBySession = typeof next === 'function' ? next(bypassBySession) : next
    },
    tabs,
    tabsRef: {
      get current() {
        return tabs
      },
    },
    setTabs: (next: Tab[] | ((prev: Tab[]) => Tab[])) => {
      tabs = typeof next === 'function' ? next(tabs) : next
    },
    setActiveId: () => null,
    setOpeningConversation: () => null,
    credentialAccessRef: { current: new Map() },
    lastCredentialSyncedRef: { current: new Map() },
  } as unknown as Parameters<typeof useConversationOpen>[0]).forkConversation
})

test('fork stores history before it is opened, without sending a message', async () => {
  let resolve!: () => void
  let entered!: () => void
  const persistEntered = new Promise<void>((done) => {
    entered = done
  })

  persist = () => {
    entered()

    return new Promise<void>((done) => {
      resolve = done
    })
  }
  const pending = fork('source')

  await persistEntered
  assert.equal(uploads.length, 1)
  assert.equal(tabs[0].sessionId, 'source')
  assert.equal(links.length, 0)
  resolve()
  await pending
  assert.equal(tabs[0].sessionId, uploads[0].sessionId)
  assert.equal(tabs[0].runtimeId, 'source-runtime')
  assert.equal(tabs[0].unsaved, false)
  assert.equal(tabs[0].streaming, false)
  assert.equal(uploads[0].import, true)
  assert.deepEqual(uploads[0].messages, sourceMessages)
  assert.deepEqual(links, [['source', uploads[0].sessionId, 'team']])
})

test('failed history storage keeps the source open and records no success notice', async () => {
  persist = async () => {
    throw new Error('offline')
  }
  await fork('source')
  assert.equal(tabs[0].sessionId, 'source')
  assert.equal(links.length, 0)
  assert.deepEqual(errors, ['Could not fork'])
})

test('a missing notice endpoint does not strand a successfully stored fork', async () => {
  link = async () => {
    throw new Error('older server')
  }
  await fork('source')
  assert.equal(tabs[0].sessionId, uploads[0].sessionId)
  assert.deepEqual(errors, ['Could not link the fork to its source'])
})

test('an empty fork is stored too', async () => {
  sourceMessages = []
  await fork('source')
  assert.deepEqual(uploads[0].messages, [])
  assert.equal(tabs[0].unsaved, false)
})

test('a slower import cannot replace a newer fork', async () => {
  let resolve!: () => void
  let entered!: () => void
  const firstEntered = new Promise<void>((done) => {
    entered = done
  })
  let count = 0

  persist = () => {
    if (++count === 1) {
      entered()

      return new Promise<void>((done) => {
        resolve = done
      })
    }

    return Promise.resolve()
  }
  const slow = fork('source')

  await firstEntered
  await fork('source')
  const newer = tabs[0].sessionId

  resolve()
  await slow
  assert.equal(tabs[0].sessionId, newer)
  assert.equal(newer, uploads[1].sessionId)
})

test('fork and edit-fork inherit workspace and Full Access permission mode for owned tasks', async () => {
  sourceDetail = {
    isOwner: true,
    workspace: { kind: 'folder', path: '/Users/dev/project', runtimeId: 'source-runtime' },
  }
  bypassBySession.source = true

  await fork('source')
  const plainFork = uploads[0]

  assert.ok(plainFork)
  assert.deepEqual(plainFork.workspace, { kind: 'folder', path: '/Users/dev/project' })
  assert.equal(plainFork.permissionMode, 'bypass')
  assert.equal(bypassBySession[plainFork.sessionId], true)
  assert.equal(bypassFetchCount, 0)

  await fork('source', { messageId: 'u1', text: 'Edited prompt' })
  const editFork = uploads[1]

  assert.ok(editFork)
  assert.deepEqual(editFork.messages, [])
  assert.deepEqual(editFork.workspace, { kind: 'folder', path: '/Users/dev/project' })
  assert.equal(editFork.permissionMode, 'bypass')
  assert.equal(bypassBySession[editFork.sessionId], true)
})

test('fork loads source permission mode from the server when not yet cached locally', async () => {
  sourceDetail = {
    isOwner: true,
    workspace: { kind: 'folder', path: '/Users/dev/project', runtimeId: 'source-runtime' },
  }
  sourceBypassFetch = async () => ({ enabled: true, bypass: true })

  await fork('source')
  const created = uploads[0]

  assert.ok(created)
  assert.equal(bypassFetchCount, 1)
  assert.equal(created.permissionMode, 'bypass')
  assert.equal(bypassBySession[created.sessionId], true)
})

test('forking a teammate conversation does not inherit their workspace or Full Access', async () => {
  sourceDetail = {
    isOwner: false,
    workspace: { kind: 'folder', path: '/Users/teammate/project', runtimeId: 'source-runtime' },
  }
  bypassBySession.source = true
  sourceBypassFetch = async () => ({ enabled: true, bypass: true })

  await fork('source')
  const created = uploads[0]

  assert.ok(created)
  assert.equal(created.workspace, undefined)
  assert.equal(created.permissionMode, undefined)
  assert.equal(bypassBySession[created.sessionId], undefined)
  assert.equal(bypassFetchCount, 0)
})

test('fork drops workspace bound to a different runtime while keeping permission mode', async () => {
  sourceDetail = {
    isOwner: true,
    runtimeId: 'new-runtime',
    workspace: { kind: 'folder', path: '/Users/dev/project', runtimeId: 'old-runtime' },
  }
  bypassBySession.source = true

  await fork('source')
  assert.equal(uploads[0]?.workspace, undefined)
  assert.equal(uploads[0]?.permissionMode, 'bypass')
})

test('failed permission-mode lookup does not block forking or drop workspace', async () => {
  sourceDetail = {
    isOwner: true,
    workspace: { kind: 'folder', path: '/Users/dev/project', runtimeId: 'source-runtime' },
  }
  sourceBypassFetch = async () => {
    throw new Error('offline')
  }

  await fork('source')
  assert.deepEqual(uploads[0]?.workspace, { kind: 'folder', path: '/Users/dev/project' })
  assert.equal(uploads[0]?.permissionMode, undefined)
  assert.equal(errors.length, 0)
})

test('editing a message while its turn runs stops that turn before the fork is stored', async () => {
  tabs[0] = { ...tabs[0], streaming: true, messages: [] }

  await fork('source', { messageId: 'u1', text: 'Edited prompt' })
  assert.deepEqual(calls, ['cancel:source:team', 'store'])
  assert.equal(tabs[0].sessionId, uploads[0].sessionId)
})

test('editing a message of an idle task sends no stop', async () => {
  tabs[0] = { ...tabs[0], streaming: false, messages: [] }

  await fork('source', { messageId: 'u1', text: 'Edited prompt' })
  assert.deepEqual(calls, ['store'])
})

test('a plain fork of a running task leaves its turn running', async () => {
  tabs[0] = { ...tabs[0], streaming: true, messages: [] }

  await fork('source')
  assert.deepEqual(calls, ['store'])
})

test('an edit whose stop request fails starts no second run', async () => {
  tabs[0] = { ...tabs[0], streaming: true, messages: [] }
  cancel = async () => {
    throw new Error('offline')
  }

  await fork('source', { messageId: 'u1', text: 'Edited prompt' })
  assert.equal(uploads.length, 0)
  assert.equal(tabs[0].sessionId, 'source')
  assert.deepEqual(errors, ['Could not send the stop request'])
})
