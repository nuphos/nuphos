// What a computer or browser call leaves behind, against a real MongoDB: in an end-to-end
// encrypted team neither its card nor the computer's activity holds the words of the call.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import { recordDeviceExecAudit } from '@/lib/agent/devices/audit'
import { closeDb, connectDb, db } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { defaultDeviceToolDeps } from './device-tool'
import { createLocalCuaHandler } from './local-cua'

const OWNER = new ObjectId()
const ENCRYPTED = new ObjectId()
const ORDINARY = new ObjectId()
const TYPED = 'the plan for Friday'
const audit = () => db().collection('agent_device_exec_audit')

/** Runs a call that types the words, on a computer that answers with them. */
async function typeIn(teamId: ObjectId) {
  const userId = OWNER.toHexString()
  const sessionId = crypto.randomUUID()
  const now = new Date()
  const frames: Record<string, unknown>[] = []
  const result = { content: [{ type: 'text' as const, text: `typed ${TYPED}` }] }

  await agentConversations().insertOne({
    sessionId,
    userId,
    teamId: teamId.toHexString(),
    createdAt: now,
    updatedAt: now,
  } as never)
  const answer = await createLocalCuaHandler(
    { userId, teamId: teamId.toHexString(), sessionId, turnKey: 'turn', locale: 'en' },
    {
      ...defaultDeviceToolDeps,
      devices: async () => [{ deviceId: 'mac', label: 'MacBook' }],
      isMember: async () => true,
      owner: async () => userId,
      connect: () => {
        const socket = new EventTarget()

        return Object.assign(socket, {
          send: () =>
            socket.dispatchEvent(
              new MessageEvent('message', { data: JSON.stringify({ t: 'result', result }) }),
            ),
          close: () => {},
          connect: async () => {
            socket.dispatchEvent(new Event('open'))
          },
        }) as never
      },
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
      audit: recordDeviceExecAudit,
    },
  )({ code: `await cua.typeText('${TYPED}')` })

  expect(answer.content).toEqual(result.content)

  return { frames, activity: await audit().find({ sessionId }).toArray() }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('what a call on a computer leaves behind', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()
    const team = {
      name: 'Acme',
      ownerID: OWNER,
      members: [{ userId: OWNER, role: 'OWNER', joinedAt: now }],
      createdAt: now,
      updatedAt: now,
    }

    await teams().insertMany([
      { ...team, _id: ENCRYPTED, encryption: { state: 'on', since: now } },
      { ...team, _id: ORDINARY },
    ] as never)
  })

  afterAll(async () => {
    const userId = OWNER.toHexString()

    await audit().deleteMany({ ownerUserId: userId })
    await agentConversations().deleteMany({ userId })
    await teams().deleteMany({ ownerID: OWNER })
    await closeDb()
  })

  test('an encrypted team shows the call its computer sealed, and keeps none of its words', async () => {
    const { frames, activity } = await typeIn(ENCRYPTED)

    expect(frames).toEqual([
      { type: 'nuphos-tool-presentation', owner: 'runtime', toolName: 'local_cua' },
    ])
    expect(activity).toMatchObject([{ deviceId: 'mac', outcome: 'ok', command: '' }])
  })

  test('any other team sees the call and finds it in the activity of the computer', async () => {
    const { frames, activity } = await typeIn(ORDINARY)

    expect(frames.map(({ type }) => type)).toEqual([
      'tool-input-available',
      'tool-output-available',
    ])
    expect(JSON.stringify(frames)).toContain(TYPED)
    expect(activity).toMatchObject([
      { deviceId: 'mac', outcome: 'ok', command: expect.stringContaining(TYPED) },
    ])
  })
})
