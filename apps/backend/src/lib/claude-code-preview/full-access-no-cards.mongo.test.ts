// Full Access shows no approval button: neither the connector card Nuphos writes nor an
// approval card the agent opens itself.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { setFullAccess, startMode } from '@/lib/agent/auto-mode/store'
import { upsertConversationShell } from '@/lib/agent/db/conversations'
import { closeDb, connectDb, db } from '@/lib/db'
import { mintPrincipal, requirePerson } from '@/lib/identity/principal'

import { nuphosToolsMcp } from './nuphos-tools-mcp'

const userId = new ObjectId()
const memberId = new ObjectId()
const teamId = new ObjectId()

/** A conversation of the owner's; `sender` is whose turn calls the tools. */
async function conversation(fullAccess: boolean, turnOrigin: 'user' | 'trigger', sender = userId) {
  const sessionId = new ObjectId().toHexString()
  const ctx = {
    userId: userId.toHexString(),
    teamId: teamId.toHexString(),
    sessionId,
    locale: 'en',
    agentRuntime: 'codex' as const,
    turnOrigin,
  }

  await upsertConversationShell({ ...ctx, title: 'Cards', firstMessage: 'hi' })
  await startMode(sessionId, ctx.userId, fullAccess ? 'source-default' : 'ask')
  const { tools } = await nuphosToolsMcp({
    ...ctx,
    userId: sender.toHexString(),
    conversationOwnerUserId: ctx.userId,
  })
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await tools[name]!({ label: name, ...args })

    if (result.isError) console.error(name, JSON.stringify(result.content))

    return result.structuredContent as Record<string, unknown>
  }
  const openCards = async () =>
    (await db().collection('agent_conversations').findOne({ sessionId }))?.inputRequests ?? []

  /** `/nuphos full-access`, as the Discord command saves it. */
  const switchOn = () =>
    setFullAccess(
      { sessionId, ownerUserId: ctx.userId },
      requirePerson(mintPrincipal('chat', sender.toHexString())),
      true,
    )

  return { call, openCards, switchOn }
}

const APPROVAL = { category: 'approval', question: 'Drop it?', body: 'Drops the test table.' }
const SERVER = { name: 'Docs', url: 'https://mcp.example.com/mcp' }

describe.skipIf(!process.env.TEST_MONGODB_URI)('approval cards and Full Access', () => {
  beforeAll(async () => {
    await connectDb()
    await db()
      .collection('teams')
      .insertOne({
        _id: teamId,
        name: 'Acme',
        ownerID: userId,
        slug: `acme-${teamId.toHexString()}`,
        members: [userId, memberId].map((id) => ({
          userId: id,
          role: 'ADMINISTRATOR',
          createdAt: new Date(),
        })),
        createdAt: new Date(),
      })
  })
  afterAll(closeDb)

  test.each([['user' as const], ['trigger' as const]])(
    'with Full Access, a Codex %s turn gets no approval card of its own',
    async (turnOrigin) => {
      const { call, openCards } = await conversation(true, turnOrigin)

      expect(await call('request_user_decision', APPROVAL)).toMatchObject({
        status: 'approval_not_needed',
      })
      expect(await openCards()).toEqual([])
    },
  )

  test.each([['user' as const], ['trigger' as const]])(
    'with Full Access, a Codex %s turn removes a connector with no card',
    async (turnOrigin) => {
      const { call, openCards } = await conversation(true, turnOrigin)
      const created = await call('manage_connector', {
        action: 'create',
        kind: 'mcp-servers',
        fields: { ...SERVER, name: `docs-${turnOrigin}` },
      })
      const [, id] = /"(?:id|_id)":"([a-f0-9]{24})"/.exec(JSON.stringify(created.connector))!

      expect(
        await call('manage_connector', { action: 'delete', kind: 'mcp-servers', id }),
      ).toMatchObject({ status: 'deleted' })
      expect(await openCards()).toEqual([])
    },
  )

  test('a preference is still asked under Full Access', async () => {
    const { call, openCards } = await conversation(true, 'user')

    await call('request_user_decision', { ...APPROVAL, category: 'preference' })
    expect(await openCards()).toHaveLength(1)
  })

  test('without Full Access both cards are still shown', async () => {
    const { call, openCards } = await conversation(false, 'user')

    await call('request_user_decision', APPROVAL)
    expect(
      await call('manage_connector', { action: 'delete', kind: 'mcp-servers', id: 'any' }),
    ).toMatchObject({ status: 'confirmation_required' })
    expect(await openCards()).toHaveLength(2)
  })

  test('a member who switched on Full Access gets no approval card in their own turn', async () => {
    const { call, openCards, switchOn } = await conversation(false, 'user', memberId)

    await switchOn()
    expect(await call('request_user_decision', APPROVAL)).toMatchObject({
      status: 'approval_not_needed',
    })
    expect(await openCards()).toEqual([])
  })

  test('a member who switched on Full Access changes a connector with no card', async () => {
    const { call, openCards, switchOn } = await conversation(false, 'user', memberId)

    await switchOn()
    const created = await call('manage_connector', {
      action: 'create',
      kind: 'mcp-servers',
      fields: { ...SERVER, name: 'docs-member' },
    })
    const [, id] = /"(?:id|_id)":"([a-f0-9]{24})"/.exec(JSON.stringify(created.connector))!

    expect(
      await call('manage_connector', { action: 'delete', kind: 'mcp-servers', id }),
    ).toMatchObject({ status: 'deleted' })
    expect(await openCards()).toEqual([])
  })
})
