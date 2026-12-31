import '@/routes/agent'

import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import {
  BOT_PERSONA_HEADING,
  BOT_PERSONA_VOICES,
  botPersonaInstructions,
} from '@/lib/agent/bot-persona'
import { hostedAvatarOwner } from '@/lib/identity/avatar-url'
import { options } from '@/lib/test/credential-options-fixture'
import { useBotFaces } from '@/lib/test/doubles/bot-faces'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { agent } from './router'

let optionsLoad = () => Promise.resolve(options)

useCredentialOptions({ getAgentCredentialOptions: () => optionsLoad() })

// A Bot made without a runtime goes on its owner's default one.
useConversationChatRoute({
  resolveNewConversationRuntime: async () => ({ agentRuntime: 'claude-code' }),
})

const turns: { text: string; avatar?: string }[] = []

useConversationTurn({
  startConversationTurn: (_data, target, text) => {
    turns.push({ text, avatar: target.avatar })

    return Promise.resolve({ status: 'started' as const, run: Promise.resolve(undefined) })
  },
})

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const otherTeam = 'cccccccccccccccccccccccc'
const caller = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const botId = 'dddddddddddddddddddddddd'

let owner = caller
let managerIds: string[] = []
let saved: (string | null)[] = []
// The background each saved face was stored with; undefined leaves it as it was.
let backgrounds: (string | undefined)[] = []
// Who each saved face is recorded as changed by.
let actors: string[] = []
let stillThere = true
let shells: Record<string, unknown>[] = []
let currentAvatar: string | undefined
let member = true
let claimWins = true
let parentSessionId: string | undefined
// The CLI token the request came with, when it came with one.
let signedInAs: Record<string, unknown> = {}

useIdentity({
  authenticateToken: async () => ({ user: { id: caller }, ...signedInAs }),
  getTeamMembership: async () => (member ? { role: 'MEMBER' } : null),
})
useAgentDb({
  getReadableConversation: async (_session, _user, team) =>
    team === teamId
      ? {
          _id: new ObjectId(botId),
          sessionId: 's1',
          userId: owner,
          teamId,
          participantIds: managerIds,
          managerIds,
          ...(currentAvatar ? { avatar: currentAvatar } : {}),
          ...(parentSessionId ? { parentSessionId } : {}),
        }
      : null,
  upsertConversationShell: async (data) => {
    shells.push(data)

    return { isNew: true }
  },
  claimBotAvatar: async (_session, avatar, actorId) => {
    if (!claimWins) {
      currentAvatar = '07-ada'

      return false
    }
    saved.push(avatar)
    actors.push(actorId)

    return true
  },
  // As the write: a face changes only on a Bot; taking it away works on any.
  setConversationAvatar: async (_session, avatar, actorId, background) => {
    if (!stillThere || (avatar !== null && !currentAvatar)) return false
    saved.push(avatar)
    backgrounds.push(background)
    actors.push(actorId)

    return true
  },
})
// Full-access grants a new Bot starts with: \`${userId}:${conversationId}\` → bypass.
const bypass = new Map<string, unknown>()
let left: string[] = []
// The Bots whose stored photos were pruned.
let pruned: string[] = []

useDb({
  db: () => ({
    collection: () => ({
      updateOne: (
        filter: { conversationId: string; userId: string },
        update: { $setOnInsert?: { bypass?: unknown } },
      ) => {
        bypass.set(`${filter.userId}:${filter.conversationId}`, update.$setOnInsert?.bypass)

        return Promise.resolve()
      },
      // The chats a Bot made a Task leaves.
      find: (filter: { agentSessionIds?: string }) => {
        if (filter.agentSessionIds) left.push(filter.agentSessionIds)

        return { toArray: () => Promise.resolve([]) }
      },
      updateMany: () => Promise.resolve(),
      // An uploaded face: nothing else is stored for this Bot, and nothing to prune.
      // A new Bot also has no parent to take its permission mode from.
      findOne: () => Promise.resolve(null),
      deleteMany: (filter: { userId: unknown }) => {
        pruned.push(String(filter.userId))

        return Promise.resolve()
      },
    }),
  }),
})
const app = new Hono().route('/agent', agent)

app.onError((error, c) =>
  c.json(
    { error: error.message, details: (error as { details?: unknown }).details },
    (error as { status?: 400 | 404 }).status ?? 500,
  ),
)
beforeEach(() => {
  left = []
  pruned = []
  owner = caller
  managerIds = []
  saved = []
  backgrounds = []
  actors = []
  stillThere = true
  shells = []
  currentAvatar = undefined
  member = true
  claimWins = true
  parentSessionId = undefined
  signedInAs = {}
  turns.length = 0
})
// Faces the team has not been given.
const closed = new Set<string>()

useBotFaces({
  faceUnavailable: async (_team, name) => !!name && closed.has(name),
  pickableFaces: async () => ['05-rembrandt', '07-ada'],
})
afterEach(() => closed.clear())
const pick = (avatar: unknown, team = teamId, background?: unknown) =>
  app.request(`/agent/conversations/s1/avatar?teamId=${team}`, {
    method: 'PATCH',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify(background === undefined ? { avatar } : { avatar, background }),
  })

test("the owner changes a Bot's face, and taking it away makes it a Task", async () => {
  currentAvatar = '07-ada'
  const response = await pick('05-rembrandt')

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ avatar: '05-rembrandt' })
  // A photo it wore before is not kept.
  expect(pruned).toEqual([botId])
  expect(left).toEqual([])
  expect((await pick(null)).status).toBe(200)
  expect(saved).toEqual(['05-rembrandt', null])
  expect(actors).toEqual([caller, caller])
  // A Task is never in a chat.
  expect(left).toEqual(['s1'])
})

test('only the owner picks; a participant may not', async () => {
  owner = 'someone-else'
  expect((await pick('07-ada')).status).toBe(404)
  managerIds = [caller]
  expect((await pick('07-ada')).status).toBe(404)
  expect(saved).toEqual([])
})

test('rejects anything that is not a catalog name', async () => {
  for (const avatar of ['../etc/passwd', 'rembrandt', '05-Rembrandt.svg', 5, ''])
    expect((await pick(avatar)).status).toBe(400)
  expect(saved).toEqual([])
})

test('a background is saved with the face, and leaving it out keeps the one there is', async () => {
  currentAvatar = '07-ada'
  const response = await pick('05-rembrandt', teamId, 'sky')

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ avatar: '05-rembrandt', background: 'sky' })
  expect((await pick('05-rembrandt', teamId, 'none')).status).toBe(200)
  expect((await pick('07-ada')).status).toBe(200)
  expect(backgrounds).toEqual(['sky', 'none', undefined])
})

test('rejects a background that is not a tint name', async () => {
  currentAvatar = '07-ada'
  for (const background of ['teal', 'Sky', '#D6E6F7', '', null, 3])
    expect((await pick('05-rembrandt', teamId, background)).status).toBe(400)
  expect(saved).toEqual([])
})

test('another team cannot see the conversation', async () => {
  expect((await pick('07-ada', otherTeam)).status).toBe(404)
  expect(saved).toEqual([])
})

test('an Agent deleted between the check and the write is not found', async () => {
  currentAvatar = '07-ada'
  stillThere = false
  expect((await pick('05-rembrandt')).status).toBe(404)
})

test('a face never makes a Task a Bot', async () => {
  parentSessionId = 'lead'
  const response = await pick('07-ada')

  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'Only a Bot has a face to change' })
  expect(saved).toEqual([])
})

// A 1x1 PNG.
const photo = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
const upload = (body: Uint8Array) =>
  app.request(`/agent/conversations/s1/avatar/image?teamId=${teamId}`, {
    method: 'PUT',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/octet-stream' },
    body,
  })

test("the owner uploads a photo as a Bot's face", async () => {
  currentAvatar = '07-ada'
  const response = await upload(photo)
  const { avatar } = (await response.json()) as { avatar: string }

  expect(response.status).toBe(200)
  expect(hostedAvatarOwner(avatar)).toBe(botId)
  expect(saved).toEqual([avatar])
  expect(actors).toEqual([caller])
})

test('a photo is only for a Bot, from its owner, and must be an image', async () => {
  expect((await upload(photo)).status).toBe(400)
  currentAvatar = '07-ada'
  expect((await upload(Buffer.from('not an image'))).status).toBe(415)
  owner = 'someone-else'
  expect((await upload(photo)).status).toBe(404)
  expect(saved).toEqual([])
})

const createBot = (body: Record<string, unknown> = {}, team = teamId) =>
  app.request(`/agent/bots?teamId=${team}`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

test('a Bot takes a sealed name longer than one in words may be', async () => {
  const title = `sealed-for:name:e2e1.1.${'A'.repeat(300)}`

  expect(await (await createBot({ title })).json()).toMatchObject({ title })
  expect((await createBot({ title: 'x'.repeat(121) })).status).toBe(400)
})

test('"+" on Bots creates a Bot with a name and its derived face, before any message', async () => {
  const response = await createBot()
  const body = (await response.json()) as { sessionId: string; title: string; avatar: string }

  expect(response.status).toBe(201)
  // A Bot works on its own: it starts in full access.
  expect(bypass.get(`${caller}:${body.sessionId}`)).toBe(true)
  expect(body.title).toBe('New Bot')
  expect(body.avatar).toMatch(/^\d{2}-[a-z-]+$/)
  expect(shells).toEqual([
    {
      sessionId: body.sessionId,
      userId: caller,
      teamId,
      title: 'New Bot',
      firstMessage: '',
      // All, as a new chat starts.
      credentialAccess: expect.objectContaining({ allCredentials: true, allDevices: true }),
      bot: {
        // Private: a client that never asks for public makes no public Bot (#5683).
        avatar: body.avatar,
        change: {
          kind: 'bot_changed',
          at: expect.any(Date),
          actorId: caller,
          via: 'new_bot',
          avatar: body.avatar,
        },
      },
      // On its owner's default agent, so every list shows its runtime from the start.
      agentRuntime: 'claude-code',
    },
  ])
})

test('an agent token creates a Bot without Full Access, which stays its person’s', async () => {
  signedInAs = { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }
  const response = await createBot()
  const { sessionId } = (await response.json()) as { sessionId: string }

  expect(response.status).toBe(201)
  expect(bypass.get(`${caller}:${sessionId}`)).toBe(false)
})

test('an agent token creates a Bot without its person’s computers and custom MCP servers', async () => {
  signedInAs = { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }
  optionsLoad = () =>
    Promise.resolve({
      ...options,
      mcpServers: [{ id: 'srv', name: 'Internal', authType: 'headers' }],
    } as never)
  try {
    expect((await createBot()).status).toBe(201)
  } finally {
    optionsLoad = () => Promise.resolve(options)
  }
  const { credentialAccess } = shells[0] as { credentialAccess: Record<string, unknown> }

  expect(credentialAccess).toMatchObject({
    awsRoleIds: ['role-1'],
    githubInstallationIds: ['github'],
    deviceIds: [],
    mcpServerIds: [],
  })
  // No "All": it would fill both in again on a later turn.
  expect(credentialAccess).not.toHaveProperty('allCredentials')
  expect(credentialAccess).not.toHaveProperty('allDevices')
})

test('an agent token cannot create a public Bot, which is its person’s to share', async () => {
  signedInAs = { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }
  const response = await createBot({ public: true })

  expect(response.status).toBe(403)
  expect(shells).toEqual([])
})

test('a personal token can still create a public Bot', async () => {
  signedInAs = { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } }

  expect((await createBot({ public: true })).status).toBe(201)
  expect(shells).toEqual([
    expect.objectContaining({ bot: expect.objectContaining({ public: true }) }),
  ])
})

test('a personal token creates a Bot in Full Access, as its person does', async () => {
  signedInAs = { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } }
  const response = await createBot()
  const { sessionId } = (await response.json()) as { sessionId: string }

  expect(response.status).toBe(201)
  expect(bypass.get(`${caller}:${sessionId}`)).toBe(true)
})

test('"+" on Bots still makes the Bot when its owner\'s options cannot be read', async () => {
  optionsLoad = () => Promise.reject(new Error('down'))
  try {
    const response = await createBot()

    expect(response.status).toBe(201)
    // Nothing stored: the Bot asks its owner to choose.
    expect(shells[0]).not.toHaveProperty('credentialAccess')
  } finally {
    optionsLoad = () => Promise.resolve(options)
  }
})

test('"+" on Bots may start a Bot on a picked background', async () => {
  const response = await createBot({ avatar: '07-ada', background: 'peach' })

  expect(response.status).toBe(201)
  expect(await response.json()).toMatchObject({ avatar: '07-ada', avatarBackground: 'peach' })
  expect(shells[0]?.bot).toMatchObject({ avatar: '07-ada', background: 'peach' })
  // None is no background at all.
  expect((await createBot({ background: 'none' })).status).toBe(201)
  expect(shells[1]?.bot).not.toHaveProperty('background')
  expect((await createBot({ background: 'teal' })).status).toBe(400)
  expect(shells).toHaveLength(2)
})

const makeBot = () =>
  app.request(`/agent/conversations/s1/bot?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token' },
  })

test('"Make this a Bot" gives the Task its face and asks it to name itself', async () => {
  const response = await makeBot()
  const { avatar } = (await response.json()) as { avatar: string }

  expect(response.status).toBe(200)
  expect(saved).toEqual([avatar])
  expect(actors).toEqual([caller])
  expect(turns).toHaveLength(1)
  expect(turns[0]?.avatar).toBe(avatar)
  expect(turns[0]?.text).toContain('update_self')
})

test('"Make this a Bot" leaves a Bot as it is, and only the owner may', async () => {
  currentAvatar = '07-ada'
  expect(await (await makeBot()).json()).toEqual({ avatar: '07-ada' })
  currentAvatar = undefined
  owner = 'someone-else'
  expect((await makeBot()).status).toBe(404)
  expect(saved).toEqual([])
  expect(turns).toEqual([])
})

test('"Make this a Bot" refuses a sub-task', async () => {
  parentSessionId = 'parent'
  expect((await makeBot()).status).toBe(400)
  expect(saved).toEqual([])
  expect(turns).toEqual([])
})

test('"+" on Bots places the Bot on the runtime a new chat would use', async () => {
  const response = await createBot({
    runtimeId: 'rt_local-1',
    agentRuntime: 'claude-code',
    runtimeLabel: 'This Mac',
  })

  expect(response.status).toBe(201)
  expect(shells[0]).toMatchObject({
    agentRuntime: 'claude-code',
    runtimeId: 'rt_local-1',
    runtimeLabel: 'This Mac',
  })
})

test('"+" on Bots rejects a runtime that is not one', async () => {
  expect((await createBot({ agentRuntime: 'not-a-runtime' })).status).toBe(400)
  expect((await createBot({ runtimeId: '../x' })).status).toBe(400)
  expect(shells).toEqual([])
})

test('"+" on Bots needs membership in the team', async () => {
  member = false
  expect((await createBot()).status).toBe(403)
  expect(shells).toEqual([])
})

test('"Make this a Bot" clicked twice at once starts one turn', async () => {
  claimWins = false

  expect(await (await makeBot()).json()).toEqual({ avatar: '07-ada' })
  expect(saved).toEqual([])
  expect(turns).toEqual([])
})

test('coordination starter saves durable instructions without a primary role', async () => {
  const response = await createBot({
    title: 'Coordinator',
    starter: 'coordinate',
    onboarding: true,
  })

  expect(response.status).toBe(201)
  expect(shells[0]?.instructions).toContain('list_tasks')
  expect(shells[0]?.instructions).toContain('never grants human approval')
  expect(shells[0]?.botOnboarding).toBe('pending')
  expect(shells[0]).not.toHaveProperty('primary')
  expect(turns).toHaveLength(0)
})

test('ordinary onboarding learns purpose and persists it', async () => {
  const response = await createBot({ title: 'Research Expert', onboarding: true })

  expect(response.status).toBe(201)
  expect(shells[0]?.instructions).toContain('one focused question')
  expect(shells[0]?.instructions).toContain('never as a question at the end of a chat post')
  expect(shells[0]?.instructions).toContain('update_self')
})

test('an owner picks the voice a new Bot starts with; leaving it out adds no personality', async () => {
  expect((await createBot({ onboarding: true, persona: 'gentle' })).status).toBe(201)
  expect(shells[0]?.instructions).toContain('Your voice (plain, kind and clear)')
  expect(shells[0]?.instructions).not.toContain('sharp-tongued')
  expect((await createBot({ onboarding: true, persona: 'cheeky' })).status).toBe(201)
  expect(shells[1]?.instructions).toContain('sharp-tongued')
  expect((await createBot({ onboarding: true })).status).toBe(201)
  expect(shells[2]?.instructions).not.toContain('Personality (its owner can change it)')
  expect(shells[2]?.instructions).not.toContain('sharp-tongued')
})

test('every voice on offer can be picked for a new Bot', async () => {
  const picks = ['professional', 'concise', 'coach'] as const

  for (const [index, persona] of picks.entries()) {
    expect((await createBot({ onboarding: true, persona })).status).toBe(201)
    expect(shells[index]?.instructions).toContain(BOT_PERSONA_VOICES[persona])
  }
})

type Read = { current: string | null; overBy: Record<string, number> }

const botPersona = (body: Record<string, unknown>) =>
  app.request(`/agent/bot-persona?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

test('Bot details reads which personality the instructions carry, without changing them', async () => {
  const instructions = `Starter.\n\n${botPersonaInstructions('coach')}`
  const read = await botPersona({ instructions })

  expect(read.status).toBe(200)
  expect(((await read.json()) as Read).current).toBe('coach')
  expect(
    ((await (await botPersona({ instructions: 'Starter.' })).json()) as Read).current,
  ).toBeNull()
  expect(
    (
      (await (
        await botPersona({ instructions: `Starter.\n\n${BOT_PERSONA_HEADING}:\nBe a pirate.` })
      ).json()) as Read
    ).current,
  ).toBe('custom')
})

test('picking a personality returns the instructions with only that section switched', async () => {
  const instructions = `Starter.\n\n${botPersonaInstructions('cheeky')}\n\nMore rules.`
  const response = await botPersona({ instructions, persona: 'concise' })

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    current: 'concise',
    instructions: `Starter.\n\n${botPersonaInstructions('concise')}\n\nMore rules.`,
  })
})

test('an unknown personality, a bad body or a result that is too long is rejected', async () => {
  expect((await botPersona({ instructions: 'x', persona: 'savage' })).status).toBe(400)
  expect((await botPersona({ persona: 'gentle' })).status).toBe(400)
  expect((await botPersona({ instructions: 'x', extra: 1 })).status).toBe(400)
  expect((await botPersona({ instructions: 'x'.repeat(7900), persona: 'cheeky' })).status).toBe(400)
})

test('a too-long result reports the limit, the resulting length and the excess', async () => {
  const instructions = 'x'.repeat(7900)
  const expected = `${instructions}\n\n${botPersonaInstructions('cheeky')}`.length
  const response = await botPersona({ instructions, persona: 'cheeky' })
  const { error, details } = (await response.json()) as { error: string; details: unknown }

  expect(response.status).toBe(400)
  expect(details).toEqual({ limit: 8000, length: expected, overBy: expected - 8000 })
  expect(error).toContain(`${expected} characters`)
})

test('reading the personality also says how far each one would go past the limit', async () => {
  const instructions = 'x'.repeat(7900)
  const { overBy } = (await (await botPersona({ instructions })).json()) as Read

  for (const persona of ['gentle', 'professional', 'concise', 'coach', 'cheeky'] as const) {
    const length = `${instructions}\n\n${botPersonaInstructions(persona)}`.length

    expect(overBy[persona]).toBe(Math.max(0, length - 8000))
  }
  expect(overBy.cheeky).toBeGreaterThan(0)
  expect(
    ((await (await botPersona({ instructions: 'Starter.' })).json()) as Read).overBy.cheeky,
  ).toBe(0)
})

test('a voice without onboarding adds nothing, and an unknown voice is rejected', async () => {
  expect((await createBot({ persona: 'gentle' })).status).toBe(201)
  expect(shells[0]?.instructions).toBeUndefined()
  expect((await createBot({ onboarding: true, persona: 'savage' })).status).toBe(400)
})

test('unknown starters and invalid onboarding values are rejected', async () => {
  expect((await createBot({ starter: 'admin' })).status).toBe(400)
  expect((await createBot({ onboarding: 'yes' })).status).toBe(400)
})

test('a face the team has not been given is refused on every path that picks one', async () => {
  closed.add('30-christmas-napoleon')
  currentAvatar = '07-ada'
  expect((await pick('30-christmas-napoleon')).status).toBe(400)
  expect((await createBot({ avatar: '30-christmas-napoleon' })).status).toBe(400)
  expect(saved).toEqual([])
  expect(shells).toEqual([])
  expect((await pick('05-rembrandt')).status).toBe(200)
})

test('the faces a team can pick are listed for the pickers', async () => {
  const response = await app.request(`/agent/bot-faces?teamId=${teamId}`, {
    headers: { authorization: 'Bearer test-token' },
  })

  expect(await response.json()).toEqual({ faces: ['05-rembrandt', '07-ada'] })
})

test('a Bot keeps a face that is no longer available until its owner picks another', async () => {
  closed.add('30-christmas-napoleon')
  currentAvatar = '30-christmas-napoleon'
  expect((await pick('30-christmas-napoleon', teamId, 'sky')).status).toBe(200)
  expect(saved).toEqual(['30-christmas-napoleon'])
})
