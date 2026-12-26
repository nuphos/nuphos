// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { agentInstructions, agentInstructionSwitches } from '@/models'

import { instructionsUpdate, loadInstructionsBlock } from './prompt'
import { createInstruction, listInstructions, setScopeEnabled } from './service'

const teamId = new ObjectId().toHexString()
const admin = { teamId, userId: 'admin', role: 'ADMINISTRATOR' } as never
const editor = { teamId, userId: 'editor', role: 'EDITOR' } as never
const sessionId = randomUUID()
const block = (userId: string) => loadInstructionsBlock(teamId, userId, sessionId)
const turn = () => instructionsUpdate(teamId, 'editor', sessionId, false)

describe.skipIf(!process.env.TEST_MONGODB_URI)(
  'turning an Instructions scope off, against Mongo',
  () => {
    beforeAll(async () => {
      await connectDb()
      await agentConversations().insertOne({
        sessionId,
        teamId,
        userId: 'editor',
        title: 'A task',
        firstMessage: '',
        messageCount: 0,
        createdAt: new Date(),
        lastActiveAt: new Date(),
      })
      await createInstruction(admin, {
        scope: 'team',
        title: 'Team rule',
        content: 'Always reply in French.',
      })
      await createInstruction(editor, {
        scope: 'personal',
        title: 'My rule',
        content: 'Keep it short.',
      })
    })
    afterAll(async () => {
      await agentConversations().deleteMany({ teamId })
      await agentInstructions().deleteMany({ teamId: new ObjectId(teamId) })
      await agentInstructionSwitches().deleteMany({ _id: { $regex: `^${teamId}:` } })
      await closeDb()
    })

    test('team scope: off drops it from new and running sessions, on brings it back', async () => {
      expect(await block('editor')).toContain('Always reply in French.')
      await (await turn()).given()

      await setScopeEnabled(admin, 'team', false)
      expect(await block('editor')).not.toContain('Always reply in French.')
      expect(await block('editor')).toContain('Keep it short.')
      const off = await turn()

      expect(off.text).not.toContain('Always reply in French.')
      expect(off.text).toContain('Keep it short.')
      await off.given()
      expect((await listInstructions(editor)).team).toHaveLength(1)
      expect((await listInstructions(editor)).off).toEqual({ team: true, personal: false })

      await setScopeEnabled(admin, 'team', true)
      expect(await block('editor')).toContain('Always reply in French.')
      expect((await turn()).text).toContain('Always reply in French.')
    })

    test('personal scope: an editor switches their own, and only theirs', async () => {
      await setScopeEnabled(editor, 'personal', false)
      expect(await block('editor')).not.toContain('Keep it short.')
      expect(await block('editor')).toContain('Always reply in French.')
      await setScopeEnabled(editor, 'personal', true)
      expect(await block('editor')).toContain('Keep it short.')
    })

    test('an editor cannot switch the team scope', async () => {
      await expect(setScopeEnabled(editor, 'team', false)).rejects.toMatchObject({ status: 403 })
      expect(await block('editor')).toContain('Always reply in French.')
    })
  },
)
