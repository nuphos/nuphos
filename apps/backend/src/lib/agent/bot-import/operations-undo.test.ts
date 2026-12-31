import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { hostedAvatarPath } from '@/lib/identity/avatar-url'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useChannelChat } from '@/lib/test/doubles/channel-chat'
import { useAvatarUpload } from '@/lib/test/doubles/avatar-upload'
import { useDbChannels } from '@/lib/test/doubles/db-channels'
import { useSkillStoreService } from '@/lib/test/doubles/skill-store-service'
import { useTriggerService } from '@/lib/test/doubles/trigger-service'

import { newImportBatch } from './batch'
import { botBundleSchema } from './manifest'

import type { BotBundleArchive } from './archive'

// Imported after the doubles above register, so operations binds to them.
const { importOperations } = await import('./operations')
const { skillInstallNames } = await import('./bot-parts')

const TEAM = '0123456789abcdef01234567'
const owner = { userId: 'alice', teamId: TEAM, runtimeId: 'runtime', agentRuntime: 'codex' }

type Row = {
  sessionId: string
  userId: string
  teamId: string
  kind: string
  members: string[]
  avatar: string
  leadAgentSessionId?: string
}

// Everything an import writes, so a test can compare all of it at once.
const stored = {
  conversations: new Map<string, Row>(),
  modes: new Set<string>(),
  skills: new Set<string>(),
  triggers: new Map<string, string>(),
  photos: new Set<string>(),
}
const BOT_ID = new ObjectId()
const photoUrl = (hash: string) =>
  `${config.auth.publicBaseUrl}${hostedAvatarPath(BOT_ID.toHexString(), hash.repeat(64))}`
let failOn: 'none' | 'trigger' | 'skill' | 'member' = 'none'
let skillUndoFails = false
// Holds the schedules of one Bot until `release`, then refuses them.
let held: { sessionId: string; reached: () => void; release: Promise<void> } | undefined

useAgentDb({
  getConversationBySessionId: (sessionId) => {
    const row = stored.conversations.get(sessionId)

    return Promise.resolve(row && { ...row, _id: BOT_ID, agentSessionIds: [...row.members] })
  },
  updateBotSelf: (sessionId, _userId, _teamId, { avatar }) => {
    const row = stored.conversations.get(sessionId)

    if (row && avatar !== undefined) row.avatar = avatar

    return Promise.resolve(true)
  },
  upsertConversationShell: ({ sessionId, userId, teamId }) => {
    if (!stored.conversations.has(sessionId))
      stored.conversations.set(sessionId, {
        sessionId,
        userId,
        teamId: teamId!,
        kind: 'channel',
        members: [],
        avatar: '07-ada',
      })

    return Promise.resolve()
  },
  agentConversations: () => ({
    updateOne: (
      { sessionId }: { sessionId: string },
      { $set, $unset }: { $set?: Partial<Row>; $unset?: object },
    ) => {
      const row = stored.conversations.get(sessionId)

      if (row && $set?.leadAgentSessionId) row.leadAgentSessionId = $set.leadAgentSessionId
      if (row && $unset && 'leadAgentSessionId' in $unset) delete row.leadAgentSessionId

      return Promise.resolve({ matchedCount: 1 })
    },
    deleteOne: ({ sessionId }: { sessionId: string }) =>
      Promise.resolve({ deletedCount: Number(stored.conversations.delete(sessionId)) }),
  }),
})
useAutoModeStore({
  startMode: (sessionId) => {
    stored.modes.add(sessionId)

    return Promise.resolve(false)
  },
  forgetMode: (sessionId) => {
    stored.modes.delete(sessionId)

    return Promise.resolve()
  },
})
useDbChannels({
  addChannelAgent: (channel, agent) => {
    if (failOn === 'member' && agent === 'second') return Promise.reject(new Error('offline'))
    stored.conversations.get(channel)?.members.push(agent)

    return Promise.resolve()
  },
  removeChannelAgent: (channel, agent) => {
    const row = stored.conversations.get(channel)

    if (row) row.members = row.members.filter((member) => member !== agent)

    return Promise.resolve(null)
  },
})
useChannelChat({ postChannelMessage: () => Promise.resolve(true) })
useAvatarUpload({
  storeAvatar: () => {
    stored.photos.add(photoUrl('a'))

    return Promise.resolve(photoUrl('a'))
  },
  deleteUserAvatars: () => {
    stored.photos.clear()

    return Promise.resolve()
  },
})
useSkillStoreService({
  skillPackageEtags: (scope, name) =>
    Promise.resolve(
      Object.fromEntries(
        [...stored.skills]
          .filter((key) => key.startsWith(`${scope}/skills/${name}/`))
          .map((key) => [key.slice(scope.length + 1), 'etag']),
      ),
    ),
  putSkillObjects: (scope, writes) => {
    for (const { key } of writes) stored.skills.add(`${scope}/${key}`)
    if (failOn === 'skill') return Promise.reject(new Error('storage offline'))

    return Promise.resolve({ revision: 'r1' })
  },
  deleteSkillByName: (scope, name) => {
    if (skillUndoFails) return Promise.reject(new Error('storage offline'))
    const mine = [...stored.skills].filter((key) => key.startsWith(`${scope}/skills/${name}/`))

    if (!mine.length) return Promise.reject(new AppError(404, 'skill_not_found', 'Not found'))
    for (const key of mine) stored.skills.delete(key)

    return Promise.resolve({ revision: 'r2' })
  },
})
const triggerId = (sessionId: string, name: string) => `trigger-${sessionId}-${name}`

useTriggerService({
  createTrigger: async (input, _actor, onExisting) => {
    const id = triggerId(input.targetSessionId, input.name)

    if (held?.sessionId === input.targetSessionId) {
      held.reached()
      await held.release
      throw new Error('quota')
    }

    // Like the real one: a known dedupeKey answers with the Trigger made before.
    if (stored.triggers.has(id)) {
      onExisting?.()

      return { id, name: input.name }
    }
    // The second schedule fails, once the first one exists.
    if (failOn === 'trigger' && stored.triggers.size) throw new Error('quota')

    stored.triggers.set(id, input.targetSessionId)

    return { id, name: input.name }
  },
  deleteTrigger: (id) => {
    stored.triggers.delete(id)

    return Promise.resolve()
  },
})

beforeEach(() => {
  for (const kept of Object.values(stored)) kept.clear()
  failOn = 'none'
  skillUndoFails = false
  held = undefined
})

const sizes = () => Object.fromEntries(Object.entries(stored).map(([name, of]) => [name, of.size]))
const nothing = { conversations: 0, modes: 0, skills: 0, triggers: 0, photos: 0 }

function importOf(instructions = 'Write cited briefs.', copyId?: string) {
  const routine = (key: string) => ({
    key,
    name: key,
    prompt: 'Summarize issues',
    requestedEnabled: true,
    timeZone: 'Asia/Taipei',
    schedule: { kind: 'cron', expression: '0 9 * * *' },
  })
  const manifest = botBundleSchema.parse({
    format: 'nuphos-bot-bundle',
    version: 1,
    source: { application: 'grok-bot', exportedAt: '2026-11-25T00:00:00Z' },
    bots: [
      {
        key: 'research',
        name: 'Research',
        instructions,
        avatar: 'avatar.png',
        skills: [{ key: 'notes', directory: 'skills/notes' }],
        schedules: [routine('daily'), routine('weekly')],
      },
    ],
    chats: [
      {
        key: 'desk',
        name: 'Desk',
        members: ['research'],
        schedules: [routine('standup'), routine('review')],
      },
    ],
  })
  const batch = newImportBatch(owner, 'digest', manifest, copyId)
  const archive: BotBundleArchive = {
    digest: 'digest',
    manifest,
    files: new Map([
      ['skills/notes/SKILL.md', new TextEncoder().encode('# Notes')],
      ['avatar.png', new Uint8Array([1])],
    ]),
    expandedBytes: 7,
  }
  const operations = importOperations(batch, archive, async () => {}, 'ask')
  const item = (kind: 'bot' | 'chat') => batch.items.find((i) => i.kind === kind)!

  return {
    item: item('bot'),
    chat: item('chat'),
    apply: () => operations.bot(manifest.bots[0]!, item('bot'), true),
    applyChat: (members: string[], lead?: string) =>
      operations.chat(manifest.chats[0]!, item('chat'), members, lead, false),
  }
}

test('skills from the file belong to the imported Bot', async () => {
  const { item, apply } = importOf()

  await apply()

  expect([...stored.skills]).toEqual([
    `teams/${TEAM}/users/alice/bots/${item.sessionId}/skills/notes/SKILL.md`,
  ])
})

test('applying the same import again makes no second Bot and no second skill', async () => {
  const { apply } = importOf()

  await apply()
  const once = { sizes: sizes(), skills: [...stored.skills] }

  await apply()
  expect({ sizes: sizes(), skills: [...stored.skills] }).toEqual(once)
})

test('only a skill name Nuphos uses itself changes', () => {
  const names = skillInstallNames(['notes', 'github', 'imported-github', 'plan'], ['github'])

  expect(Object.fromEntries(names)).toEqual({
    notes: 'notes',
    github: 'imported-github-2',
    'imported-github': 'imported-github',
    plan: 'imported-plan',
  })
})

test.each(['trigger', 'skill'] as const)(
  'an apply that fails at a %s leaves nothing, and a retry imports it all',
  async (step) => {
    const { apply } = importOf()

    failOn = step
    await expect(apply()).rejects.toThrow()
    expect(sizes()).toEqual(nothing)

    failOn = 'none'
    await apply()
    expect(sizes()).toMatchObject({ modes: 1, skills: 1, triggers: 2 })
  },
)

test('a retry that fails on a complete Bot keeps what the first apply made', async () => {
  const { item, apply } = importOf()

  await apply()
  const bot = stored.conversations.get(item.sessionId)!

  // Its owner has picked another photo and removed one schedule since.
  bot.avatar = photoUrl('b')
  stored.photos.add(photoUrl('b'))
  stored.triggers.delete(triggerId(item.sessionId, 'weekly'))
  const before = { sizes: sizes(), skills: [...stored.skills], photos: [...stored.photos] }

  failOn = 'trigger'
  await expect(apply()).rejects.toThrow('A schedule could not be imported')
  expect({ sizes: sizes(), skills: [...stored.skills], photos: [...stored.photos] }).toEqual(before)
  expect(stored.conversations.get(item.sessionId)?.avatar).toBe(photoUrl('b'))
})

test('a retry that fails puts back the face the Bot had', async () => {
  const { item, apply } = importOf()

  await apply()
  stored.conversations.get(item.sessionId)!.avatar = '03-ada'
  stored.photos.clear()
  stored.triggers.delete(triggerId(item.sessionId, 'weekly'))

  failOn = 'trigger'
  await expect(apply()).rejects.toThrow('A schedule could not be imported')
  expect(stored.conversations.get(item.sessionId)?.avatar).toBe('03-ada')
  expect(stored.photos.size).toBe(0)
})

test('a second copy that fails keeps the skills of the first', async () => {
  await importOf().apply()
  const skills = [...stored.skills]

  stored.triggers.clear()
  failOn = 'trigger'
  await expect(importOf(undefined, 'copy').apply()).rejects.toThrow()
  expect([...stored.skills]).toEqual(skills)
})

test('two copies applied at once: the first one fails, the second keeps everything', async () => {
  const first = importOf(undefined, 'first')
  const second = importOf(undefined, 'second')
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()

  held = {
    sessionId: first.item.sessionId,
    reached: reached.resolve,
    release: release.promise,
  }
  const failing = first.apply()

  // The first copy has written its skills and waits on its schedules.
  await reached.promise
  expect(stored.skills.size).toBe(1)
  await second.apply()
  release.resolve()
  await expect(failing).rejects.toThrow()

  expect([...stored.conversations.keys()]).toEqual([
    second.item.sessionId,
    second.item.privateChatId!,
  ])
  expect([...stored.skills]).toEqual([
    `teams/${TEAM}/users/alice/bots/${second.item.sessionId}/skills/notes/SKILL.md`,
  ])
  expect([...stored.triggers.values()]).toEqual([second.item.sessionId, second.item.sessionId])
})

test('instructions that cannot be filled in fail before anything is made', async () => {
  const { apply } = importOf('Read {{file:missing.txt}} first.')

  await expect(apply()).rejects.toMatchObject({ code: 'missing_file_reference' })
  expect(sizes()).toEqual(nothing)
})

test('one part that cannot be taken back does not keep the others', async () => {
  const { apply } = importOf()

  failOn = 'trigger'
  skillUndoFails = true
  await expect(apply()).rejects.toThrow('A schedule could not be imported')
  expect(sizes()).toEqual({ ...nothing, skills: 1 })
})

test('a group chat that fails is removed, and one from an earlier apply keeps its members', async () => {
  const { chat, applyChat } = importOf()

  failOn = 'member'
  await expect(applyChat(['first', 'second'])).rejects.toThrow('offline')
  expect(sizes()).toEqual(nothing)

  failOn = 'none'
  await applyChat(['first'])
  failOn = 'member'
  await expect(applyChat(['first', 'second'])).rejects.toThrow('offline')
  expect(new Set(stored.conversations.get(chat.sessionId)?.members)).toEqual(new Set(['first']))
})

test.each([undefined, 'first'])(
  'a retry of a group chat that fails puts back its lead (%s)',
  async (lead) => {
    const { chat, applyChat } = importOf()

    await applyChat(['first'], lead)
    stored.triggers.clear()
    failOn = 'trigger'
    await expect(applyChat(['first', 'second'], 'second')).rejects.toThrow(
      'A schedule could not be imported',
    )
    const row = stored.conversations.get(chat.sessionId)

    expect(new Set(row?.members)).toEqual(new Set(['first']))
    expect(row?.leadAgentSessionId).toBe(lead)
  },
)
