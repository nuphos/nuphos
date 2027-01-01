// An end-to-end encrypted team's conversations keep no first message, get no title made from
// one, and keep a title or a Bot's name only as ciphertext (nuphos/nuphos#7147, #7148). Runs when
// TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { botInstructions } from '../bot-instructions'
import { botPersonaInstructions } from '../bot-persona'

import { renameConversation, updateBotSelf, updateConversationTitle } from './maintenance'
import { agentConversations } from './shared'
import { syncConversationTranscriptUnlocked } from './transcript'

const PLAIN = new ObjectId()
const ENCRYPTED = new ObjectId()
const USER = new ObjectId().toHexString()
const FIRST = 'Rotate the staging database password tonight'
const BARE = `e2e1.1.${'c2VhbGVk'.repeat(8)}`
const SEALED = `sealed-for:name:${BARE}`
// As long as 120 characters of Chinese come out.
const LONG = `sealed-for:name:e2e1.1.${'c2VhbGVk'.repeat(67)}`

const sync = (teamId: ObjectId, title = '') =>
  syncConversationTranscriptUnlocked({
    sessionId: `titles-${teamId.toHexString()}`,
    userId: USER,
    teamId: teamId.toHexString(),
    title,
    firstMessage: FIRST,
    messages: [],
    agentRuntime: 'claude-code',
  })
const stored = (teamId: ObjectId) =>
  agentConversations().findOne({ sessionId: `titles-${teamId.toHexString()}` })

describe.skipIf(!process.env.TEST_MONGODB_URI)('titles in an encrypted team', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()
    const team = {
      name: 'Acme test team',
      ownerID: new ObjectId(USER),
      members: [],
      createdAt: now,
      updatedAt: now,
    }

    await teams().insertMany([
      { _id: PLAIN, ...team },
      { _id: ENCRYPTED, ...team, encryption: { state: 'enabling', since: now } },
    ] as never[])
  })
  afterAll(async () => {
    await teams().deleteMany({ _id: { $in: [PLAIN, ENCRYPTED] } })
    await agentConversations().deleteMany({ sessionId: { $regex: '^titles-' } })
    await closeDb()
  })

  test('a plaintext team is named after its first message', async () => {
    await sync(PLAIN)
    await sync(PLAIN)

    expect(await stored(PLAIN)).toMatchObject({ firstMessage: FIRST, title: FIRST })
  })

  test('an encrypted team keeps neither, on insert or on a later sync', async () => {
    expect(await sync(ENCRYPTED)).toEqual({ isNew: true })
    expect(await stored(ENCRYPTED)).toMatchObject({ firstMessage: '', title: '' })

    await sync(ENCRYPTED)
    expect(await stored(ENCRYPTED)).toMatchObject({ firstMessage: '', title: '' })
  })

  test('an encrypted team keeps a title only as ciphertext', async () => {
    const sessionId = `titles-${ENCRYPTED.toHexString()}`
    const teamId = ENCRYPTED.toHexString()

    // An agent's create_thread title arrives the same way: in plaintext, and dropped.
    await sync(ENCRYPTED, 'Rotate the password')
    expect((await stored(ENCRYPTED))?.title).toBe('')
    await sync(ENCRYPTED, SEALED)
    expect((await stored(ENCRYPTED))?.title).toBe(SEALED)

    await expect(renameConversation(sessionId, USER, teamId, 'Rotate it')).rejects.toThrow(
      'Titles in an end-to-end encrypted team are encrypted',
    )
    // An envelope that does not say it is a name opens for no reader that meets it elsewhere.
    await expect(renameConversation(sessionId, USER, teamId, BARE)).rejects.toThrow('encrypted')
    expect(await renameConversation(sessionId, USER, teamId, LONG)).toBe(true)
    expect((await stored(ENCRYPTED))?.title).toBe(LONG)
    expect(await renameConversation(sessionId, USER, teamId, 'x'.repeat(121))).toBe(false)
  })

  test('a Bot names itself only with a sealed name', async () => {
    const sessionId = 'titles-bot'
    const teamId = ENCRYPTED.toHexString()
    const bot = { sessionId, userId: USER, teamId, title: SEALED, avatar: '07-ada' }

    await agentConversations().insertOne(bot as never)
    await expect(updateBotSelf(sessionId, USER, teamId, { title: 'Olive' })).rejects.toThrow(
      'Titles in an end-to-end encrypted team are encrypted',
    )
    expect((await agentConversations().findOne({ sessionId }))?.title).toBe(SEALED)
    expect(await updateBotSelf(sessionId, USER, teamId, { title: LONG })).toEqual({ title: LONG })
    expect((await agentConversations().findOne({ sessionId }))?.title).toBe(LONG)
  })

  test('a Bot’s instructions are kept only sealed, whatever they were before', async () => {
    const sessionId = 'titles-bot-instructions'
    const teamId = ENCRYPTED.toHexString()
    const before = `Be brief.\n\n${botPersonaInstructions('coach')}`
    const bot = { sessionId, userId: USER, teamId, avatar: '07-ada', instructions: before }
    const now = async () => (await agentConversations().findOne({ sessionId }))?.instructions
    const save = (instructions: string) => updateBotSelf(sessionId, USER, teamId, { instructions })
    // As long as 8000 characters of Chinese come out.
    const long = `sealed-for:name:e2e1.1.${'c2VhbGVk'.repeat(4006)}`

    await agentConversations().insertOne(bot as never)
    for (const words of ['Be kind.', BARE])
      await expect(save(words)).rejects.toThrow("A Bot's instructions in an end-to-end encrypted")
    expect(await now()).toBe(before)
    for (const sealed of [SEALED, long]) {
      expect(await save(sealed)).toEqual({ instructions: sealed })
      expect(await now()).toBe(sealed)
    }
    expect(botInstructions.safeParse(long).success).toBe(true)
    await save('')
    expect(await now()).toBe('')
  })

  test('an agent naming a conversation from before encryption keeps it unnamed', async () => {
    const sessionId = 'titles-before-encryption'
    const teamId = ENCRYPTED.toHexString()

    await agentConversations().insertOne({ sessionId, userId: USER, teamId, title: '' } as never)

    expect(await updateConversationTitle(sessionId, USER, teamId, 'Rotate the password')).toBe(
      false,
    )
    expect((await agentConversations().findOne({ sessionId }))?.title).toBe('')
    expect(await updateConversationTitle(sessionId, USER, teamId, SEALED)).toBe(true)
    expect((await agentConversations().findOne({ sessionId }))?.title).toBe(SEALED)
  })
})
