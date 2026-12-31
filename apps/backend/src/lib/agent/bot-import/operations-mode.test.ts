import { beforeEach, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useChannelChat } from '@/lib/test/doubles/channel-chat'
import { useDbChannels } from '@/lib/test/doubles/db-channels'
import { signIn } from '@/lib/test/sign-in'

import { fullAccessFrom } from '../auto-mode/start-mode'
import { newImportBatch } from './batch'
import { botBundleSchema } from './manifest'

import type { BotBundleArchive } from './archive'
import type { StartMode } from '../auto-mode/start-mode'

// Imported after the doubles above register, so operations binds to them.
const { importOperations } = await import('./operations')

const TEAM = '0123456789abcdef01234567'
const owner = { userId: 'alice', teamId: TEAM, runtimeId: 'runtime', agentRuntime: 'codex' }
let created = new Set<string>()
let modes: { sessionId: string; userId: string; start: StartMode }[] = []

useAgentDb({
  // A Bot exists once createBot has stored it; before that the import makes it.
  getConversationBySessionId: (sessionId) =>
    Promise.resolve(
      created.has(sessionId)
        ? { sessionId, userId: 'alice', teamId: TEAM, kind: 'channel' }
        : undefined,
    ),
  updateBotSelf: () => Promise.resolve(true),
  upsertConversationShell: (shell) => {
    created.add(shell.sessionId)

    return Promise.resolve()
  },
  agentConversations: () => ({ updateOne: () => Promise.resolve({ matchedCount: 1 }) }),
})
useAutoModeStore({
  startMode: (sessionId, userId, start) => {
    modes.push({ sessionId, userId, start })

    return Promise.resolve(start !== 'ask')
  },
})
useDbChannels({ addChannelAgent: () => Promise.resolve() })
useChannelChat({ postChannelMessage: () => Promise.resolve(true) })

beforeEach(() => {
  created = new Set()
  modes = []
})

function importOf(
  application: 'nuphos-template' | 'grok-bot' | 'nuphos-bot',
  mode: StartMode = 'ask',
) {
  const manifest = botBundleSchema.parse({
    format: 'nuphos-bot-bundle',
    version: 1,
    source:
      application === 'nuphos-template'
        ? { application, templateId: 'research-desk', version: '1.0.0' }
        : { application, exportedAt: '2026-11-25T00:00:00Z' },
    bots: [{ key: 'research', name: 'Research', instructions: 'Write cited briefs.' }],
  })
  const batch = newImportBatch(owner, 'digest', manifest)
  const archive: BotBundleArchive = {
    digest: 'digest',
    manifest,
    files: new Map(),
    expandedBytes: 0,
  }
  const item = batch.items[0]!

  return {
    item,
    apply: () =>
      importOperations(batch, archive, async () => {}, mode).bot(manifest.bots[0]!, item, true),
  }
}

test.each(['nuphos-template', 'grok-bot', 'nuphos-bot'] as const)(
  'a Bot imported from %s starts in Full Access, chosen by the person importing it',
  async (application) => {
    const chosen = fullAccessFrom(signIn('alice'))
    const { item, apply } = importOf(application, chosen)

    await apply()

    expect(chosen).not.toBe('ask')
    expect(modes).toEqual([{ sessionId: item.sessionId, userId: 'alice', start: chosen }])
  },
)

test('a Bot imported by something acting for a person asks first', async () => {
  const { item, apply } = importOf('grok-bot', fullAccessFrom(undefined))

  await apply()

  expect(modes).toEqual([{ sessionId: item.sessionId, userId: 'alice', start: 'ask' }])
})

test.each(['fullAccess', 'permissionMode', 'mode'])('a file cannot set %s', (field) => {
  const bot = { key: 'research', name: 'Research', instructions: 'Write.', [field]: 'bypass' }
  const file = {
    format: 'nuphos-bot-bundle',
    version: 1,
    source: { application: 'nuphos-bot', exportedAt: '2026-11-25T00:00:00Z' },
    bots: [bot],
  }

  expect(botBundleSchema.safeParse(file).success).toBe(false)
})

test('a retried import keeps the mode the Bot already has', async () => {
  const { apply } = importOf('nuphos-template')

  await apply()
  await apply()

  // The Bot exists by the retry, so it is not created, and its mode is not set, again.
  expect(modes).toHaveLength(1)
})
