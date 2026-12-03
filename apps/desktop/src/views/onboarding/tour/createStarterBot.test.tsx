import assert from 'node:assert/strict'

import { afterEach, beforeEach, mock, test } from 'bun:test'

const TEAM = 'team-pied-piper'
const RUNTIME = { runtimeId: 'opencode@box-1', agentRuntime: 'opencode' }
const BOT = { key: 'nuphos-guide', sessionId: 'session-richard', privateChatId: 'chat-richard' }

// A fake backend: a Bot exists once an import is applied, and preview then says so.
let applied = false
let previews = 0
let applies = 0
let avatars = 0
let previewGate: Promise<void> = Promise.resolve()
let avatarFails = false
const remembered: { chatId: string; names: readonly string[] }[] = []

const item = () => ({ ...BOT, state: applied ? 'applied' : 'new' })

mock.module('../../../api', () => ({
  api: {
    agentPreviewStarterBot: async () => {
      previews += 1
      await previewGate

      return { id: `preview-${previews}`, items: [item()] }
    },
    agentApplyBotImport: async () => {
      applies += 1
      applied = true

      return { id: 'import-1', items: [item()] }
    },
    agentSetConversationAvatar: async () => {
      avatars += 1
      if (avatarFails) throw new Error('avatar upload failed')
    },
  },
}))
mock.module('../../../components/channels/onboardingConnectors', () => ({
  onboardingConnectorNames: (keys: readonly string[]) => keys,
  rememberOnboardingConnectors: (chatId: string, names: readonly string[]) => {
    remembered.push({ chatId, names })
  },
}))

const { createStarterBot, defaultBotName } = await import('./createStarterBot')

// Timers that fire only when a test says so, so the import "times out" on cue.
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
const timers = new Map<number, () => void>()
let nextTimer = 1
const expire = () => {
  for (const [id, fire] of timers) {
    timers.delete(id)
    fire()
  }
}

beforeEach(() => {
  applied = false
  previews = 0
  applies = 0
  avatars = 0
  avatarFails = false
  previewGate = Promise.resolve()
  remembered.length = 0
  globalThis.setTimeout = ((fire: () => void) => {
    timers.set(nextTimer, fire)

    return nextTimer++
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: number) => timers.delete(id)) as typeof clearTimeout
})

afterEach(() => {
  timers.clear()
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
})

const create = () =>
  createStarterBot({
    teamId: TEAM,
    runtime: RUNTIME,
    name: 'Richard',
    avatar: '14-napoleon',
    picks: [],
  })

test('a first try imports the Bot once and returns its private chat', async () => {
  assert.equal(await create(), 'chat-richard')
  assert.deepEqual([previews, applies, avatars], [1, 1, 1])
  assert.deepEqual(remembered, [{ chatId: 'chat-richard', names: [] }])
})

test('Retry after the avatar failed finds the Bot applied and does not import it again', async () => {
  avatarFails = true
  await assert.rejects(create(), /avatar upload failed/)
  assert.equal(applies, 1)

  avatarFails = false
  assert.equal(await create(), 'chat-richard')
  assert.equal(applies, 1, 'no second Bot')
  assert.equal(previews, 2)
})

test('Retry while a timed-out import still runs waits on it instead of starting another', async () => {
  let release = () => {}

  previewGate = new Promise((resolve) => {
    release = resolve
  })
  const first = create()

  await Promise.resolve()
  expire()
  await assert.rejects(first, /Timed out/)

  const retry = create()

  release()
  assert.equal(await retry, 'chat-richard')
  assert.deepEqual([previews, applies], [1, 1], 'one import, one Bot')
})

test('a face name becomes the suggested Bot name', () => {
  assert.equal(defaultBotName('09-frida'), 'Frida')
  assert.equal(defaultBotName('22-lady-with-an-ermine'), 'Lady with an Ermine')
})
