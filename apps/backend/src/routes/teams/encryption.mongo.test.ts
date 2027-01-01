// Turning on end-to-end encryption through Hono against a real MongoDB: only an administrator,
// only on a server that offers it, behind the backup gate and with no chat bridge, and once on it
// stays on and connects none.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { agentConversations } from '@/lib/agent/db/shared'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { holderChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { agentDevices } from '@/lib/agent/devices/store'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import {
  assertBridgesAllowed,
  enableTeamEncryption,
  teamCapabilities,
  withBridgesAllowed,
} from '@/lib/team-encryption'
import { telegramBots } from '@/lib/telegram/store'
import { useStorage } from '@/lib/test/doubles/storage'
import { addVaultDevice, devices } from '@/lib/vault'
import { approveTeamRecipient, requestTeamKey, rotateTeamKey } from '@/lib/vault-team'
import { requireTeamMember } from '@/middleware/auth'
import { fileTransferGroups, fileTransferItems } from '@/models'
import { teamByosBindings } from '@/models/team'

import { persistDiscordBinding } from '../discord-app'
import { persistSlackBinding } from '../slack-app'

import { registerTeamEncryptionRoutes } from './encryption'

import type { TeamCapabilities } from '@/lib/identity/encryption'
import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()
const KEY = Buffer.alloc(32, 1).toString('base64')

/** What `NUPHOS_TEAM_ENCRYPTION_ENABLED` sets when the server starts. */
const offered = (on: boolean) => Object.assign(config, { teamEncryptionEnabled: on })
const byDefault = config.teamEncryptionEnabled

const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? '')
  c.set('userEmail', 'admin@example.com')
  await next()
})
scoped.use('*', requireTeamMember())
registerTeamEncryptionRoutes(scoped)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

/** The objects in the temporary file store. */
const stored = new Set<string>()

useStorage({
  getStorageProvider: () => ({
    deleteObject: async ({ key }: { key: string }) => stored.delete(key),
  }),
})

async function storeFile(teamId: ObjectId): Promise<ObjectId> {
  const groupId = new ObjectId()
  const objectKey = groupId.toHexString()

  await fileTransferGroups().insertOne({ _id: groupId, teamId, status: 'ready' } as never)
  await fileTransferItems().insertOne({ groupId, teamId, objectKey, status: 'ready' } as never)
  stored.add(objectKey)

  return groupId
}

const enable = (actor: ObjectId) =>
  app.request(`/teams/${TEAM.toHexString()}/encryption`, {
    method: 'POST',
    headers: { 'x-test-user': actor.toHexString() },
  })

/** One more enrolled device of the administrator asking for the team key. */
async function device() {
  const { id } = await addVaultDevice(ADMIN.toHexString(), 'laptop', KEY)

  await devices().updateOne({ _id: id }, { $set: { state: 'enrolled' } })

  return (await requestTeamKey(TEAM.toHexString(), ADMIN.toHexString(), id)).id
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team encryption on MongoDB', () => {
  let first = ''

  beforeAll(async () => {
    await connectDb()
    offered(true)
    const now = new Date()

    await teams().insertOne({
      _id: TEAM,
      name: 'Acme test team',
      ownerID: ADMIN,
      members: [
        { userId: ADMIN, role: 'ADMINISTRATOR', joinedAt: now },
        { userId: EDITOR, role: 'EDITOR', joinedAt: now },
      ],
      createdAt: now,
      updatedAt: now,
    } as never)
    first = await device()

    await rotateTeamKey(TEAM.toHexString(), ADMIN.toHexString(), true, 1, [
      { recipientId: first, wrapped: 'a1' },
    ])
  })
  afterAll(async () => {
    offered(byDefault)
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('only an administrator, and only once the team key is backed up', async () => {
    expect((await enable(EDITOR)).status).toBe(403)
    const refused = await enable(ADMIN)

    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      'vault_team_backup_required',
    )
    expect((await teams().findOne({ _id: TEAM }))?.encryption).toBeUndefined()
  })

  test('with a second personal device it turns on, and every plaintext feature turns off', async () => {
    const second = await device()

    await approveTeamRecipient(TEAM.toHexString(), ADMIN.toHexString(), second, [
      { version: 1, wrapped: 'a2' },
    ])
    // A version an older app made has no link, so one has to be made that does.
    const unlinked = await enable(ADMIN)

    expect(unlinked.status).toBe(409)
    expect(((await unlinked.json()) as { error: { code: string } }).error.code).toBe(
      'vault_team_key_unlinked',
    )
    await rotateTeamKey(
      TEAM.toHexString(),
      ADMIN.toHexString(),
      true,
      2,
      [first, second].map((recipientId) => ({ recipientId, wrapped: 'b', holder: 'h' })),
      { link: 'l' },
    )
    // A chat bridge posts plaintext to a third party: it is disconnected first.
    const bot = await telegramBots().insertOne({ teamId: TEAM.toHexString() } as never)
    const bridged = await enable(ADMIN)

    expect(bridged.status).toBe(409)
    expect(((await bridged.json()) as { error: { message: string } }).error.message).toBe(
      'Disconnect Telegram first',
    )
    await telegramBots().deleteOne({ _id: bot.insertedId })
    // A bindings document need not hold a Slack list at all.
    await teamByosBindings().insertOne({ _id: TEAM, larkApps: [{ appId: 'cli_test' }] } as never)
    const lark = await enable(ADMIN)

    expect(((await lark.json()) as { error: { message: string } }).error.message).toBe(
      'Disconnect Lark first',
    )
    await teamByosBindings().deleteOne({ _id: TEAM })
    // Nothing else is in the way now, but a server does not offer it unless it is set to.
    offered(byDefault)
    const unavailable = await enable(ADMIN)

    expect(unavailable.status).toBe(403)
    expect(((await unavailable.json()) as { error: { code: string } }).error.code).toBe(
      'team_encryption_unavailable',
    )
    expect((await teams().findOne({ _id: TEAM }))?.encryption).toBeUndefined()
    offered(true)
    const teamIds = [TEAM.toHexString(), new ObjectId().toHexString()]

    await agentConversations().insertMany(
      teamIds.map((teamId) => ({ sessionId: teamId, teamId, forgottenFailure: 'boom' }) as never),
    )
    const files = [await storeFile(TEAM), await storeFile(TEAM)]
    const elsewhere = await storeFile(new ObjectId())

    // Every computer the team may use is told what to close, and one that cannot be told stops
    // nothing: an editor's own, a Box whose creator left, and one shared by someone outside.
    const teamId = TEAM.toHexString()
    const computers = [
      { userId: EDITOR.toHexString(), deviceId: 'own' },
      { userId: 'left', deviceId: 'box', box: { provider: 'instabox', teamId } },
      { userId: 'outside', deviceId: 'shared', access: [{ teamId }] },
      { userId: 'outside', deviceId: 'unreachable', access: [{ teamId }] },
      { userId: 'outside', deviceId: 'elsewhere', access: [{ teamId: teamIds[1] }] },
    ]

    await agentDevices().insertMany(computers as never)
    const told: unknown[] = []
    const publish = spyOn(tunnelBus(), 'publish').mockImplementation((channel, raw) => {
      if (channel.endsWith('unreachable')) return Promise.reject(new Error('bus down'))
      told.push([channel, JSON.parse(raw)])

      return Promise.resolve(1)
    })
    const response = await enable(ADMIN)

    publish.mockRestore()
    await agentDevices().deleteMany({ deviceId: { $in: computers.map((c) => c.deviceId) } })
    expect(told).toEqual(
      computers
        .slice(0, 3)
        .map((c) => [holderChannel(c.userId, c.deviceId), { t: 'revoke-actor', teamId }]),
    )
    const body = (await response.json()) as {
      encryption: { state: string; since: string }
      capabilities: TeamCapabilities
    }

    expect(response.status).toBe(200)
    expect(body.encryption.state).toBe('enabling')
    expect(body.capabilities).toEqual({
      cloudSearch: false,
      memory: false,
      pushPreviews: false,
      serverTitles: false,
      liveVoice: 'notice',
      channelBridges: false,
      plaintextTurns: false,
    })

    // Its stored turn reasons are cleared, and another team's are not.
    const kept = await agentConversations()
      .find({ sessionId: { $in: teamIds } })
      .sort({ sessionId: 1 })
      .toArray()

    expect(kept.filter((row) => row.forgottenFailure).map((row) => row.teamId)).toEqual([
      teamIds[1]!,
    ])
    await agentConversations().deleteMany({ sessionId: { $in: teamIds } })

    // The files it had stored are gone, and another team's are not.
    const left = { $in: [...files, elsewhere] }

    expect([...stored]).toEqual([elsewhere.toHexString()])
    expect(await fileTransferItems().distinct('groupId', { groupId: left })).toEqual([elsewhere])
    expect(await fileTransferGroups().distinct('_id', { _id: left })).toEqual([elsewhere])
    await fileTransferItems().deleteMany({ groupId: elsewhere })
    await fileTransferGroups().deleteOne({ _id: elsewhere })

    // Asking again changes nothing.
    const again = (await (await enable(ADMIN)).json()) as typeof body

    expect(again.encryption).toEqual(body.encryption)
    expect(await teamCapabilities(TEAM.toHexString())).toEqual(body.capabilities)
    expect((await teamCapabilities(new ObjectId().toHexString())).pushPreviews).toBe(true)
    // Nor can one be connected now.
    await expect(assertBridgesAllowed(TEAM.toHexString())).rejects.toThrow(
      'Chat bridges are off in an end-to-end encrypted team',
    )
    await assertBridgesAllowed(new ObjectId().toHexString())
  })

  test('a bridge cannot be stored while encryption turns on, nor after', async () => {
    // A bridge write in flight holds the lock encryption turns on under.
    const other = new ObjectId().toHexString()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const writing = withBridgesAllowed(other, async () => {
      entered.resolve(undefined)
      await release.promise
    })

    await entered.promise
    await expect(enableTeamEncryption(other)).rejects.toThrow(
      'Another change to this vault is in progress; retry',
    )
    release.resolve(undefined)
    await writing

    let wrote = false

    await expect(
      withBridgesAllowed(TEAM.toHexString(), () => {
        wrote = true

        return Promise.resolve()
      }),
    ).rejects.toThrow('Chat bridges are off in an end-to-end encrypted team')
    expect(wrote).toBe(false)
    // An approval that finishes after encryption turned on binds nothing.
    expect(
      await persistSlackBinding(TEAM, {
        requesterUserId: ADMIN.toHexString(),
        slackTeamId: 'T0TEST',
        slackTeamName: 'Test',
        botUserId: 'U0BOT',
        encryptedBotToken: 'sealed' as never,
        installerSlackUserId: 'U0ADMIN',
        scope: 'chat:write',
      }),
    ).toEqual({ error: 'team_end_to_end_encrypted' })
    expect(await teamByosBindings().findOne({ _id: TEAM })).toBeNull()
    expect(
      await persistDiscordBinding(TEAM, {
        pending: { teamId: TEAM.toHexString() } as never,
        discordUserId: '1',
      }),
    ).toEqual({ error: 'team_end_to_end_encrypted' })
  })
})
