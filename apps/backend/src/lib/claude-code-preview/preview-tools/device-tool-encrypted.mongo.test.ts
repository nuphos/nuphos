// A call on a computer, against a real MongoDB: an end-to-end encrypted team's takes only what
// the agent's computer sealed, names the conversation it is sealed for, and leaves its words
// neither in its card nor in the computer's activity.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import { recordDeviceExecAudit } from '@/lib/agent/devices/audit'
import { UNSUPPORTED_CLOSE_CODE } from '@/lib/agent/devices/local-runtime/socket'
import { createLocalTerminalTool } from '@/lib/agent/tools-skilled/local-terminal'
import { createLocalExecTool } from '@/lib/agent/tools-skilled/local-tools'
import { closeDb, connectDb, db } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { useAgentDeviceDispatch } from '@/lib/test/doubles/agent-devices-dispatch'

import { defaultDeviceToolDeps } from './device-tool'
import { createLocalCuaHandler } from './local-cua'

const OWNER = new ObjectId()
const ENCRYPTED = new ObjectId()
const ORDINARY = new ObjectId()
const TYPED = 'the plan for Friday'
/** What an agent's computer sends in place of the words. */
const SEALED = `e2e1.1.${'A'.repeat(59)}`
/** The whole call, sealed for the computer it is made to. */
const CALL = `e2e1.1.${'B'.repeat(59)}`
const REFUSED = 'takes only text sealed on the agent’s computer'
/** The commands a computer was sent, with the conversation each is sealed for. */
const commands: { command: string; e2e: unknown }[] = []

useAgentDeviceDispatch({
  dispatchLocalExec: async (_userId, _deviceId, command, { e2e }) => {
    commands.push({ command, e2e })

    return { status: 'ok', result: { stdout: SEALED, stderr: '', exitCode: 0 } }
  },
})

type Tool = { execute: (input: object, options: object) => Promise<unknown> }

const audit = () => db().collection('agent_device_exec_audit')

async function conversation(teamId: ObjectId) {
  const userId = OWNER.toHexString()
  const sessionId = crypto.randomUUID()
  const now = new Date()

  await agentConversations().insertOne({
    sessionId,
    userId,
    teamId: teamId.toHexString(),
    createdAt: now,
    updatedAt: now,
  } as never)

  return { userId, sessionId, teamId: teamId.toHexString() }
}

/** Runs a call that types `text`, on a computer that answers with it, or closes with `code`. */
async function typeIn(teamId: ObjectId, text = TYPED, code?: number, call?: string) {
  const { userId, sessionId, ...team } = await conversation(teamId)
  const frames: Record<string, unknown>[] = []
  const opened: unknown[] = []
  const result = { content: [{ type: 'text' as const, text }] }
  const answer = await createLocalCuaHandler(
    { userId, ...team, sessionId, turnKey: 'turn', locale: 'en' },
    {
      ...defaultDeviceToolDeps,
      devices: async () => [{ deviceId: 'mac', label: 'MacBook' }],
      isMember: async () => true,
      owner: async () => userId,
      connect: (_ctx, _deviceId, _owner, _purpose, e2e) => {
        const socket = new EventTarget()

        opened.push(e2e)

        return Object.assign(socket, {
          send: () =>
            socket.dispatchEvent(
              new MessageEvent('message', { data: JSON.stringify({ t: 'result', result }) }),
            ),
          close: () => {},
          connect: async () => {
            socket.dispatchEvent(
              code ? Object.assign(new Event('close'), { code }) : new Event('open'),
            )
          },
        }) as never
      },
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
      audit: recordDeviceExecAudit,
    },
  )({ code: text, ...(call && { call }) })

  return {
    answer,
    frames,
    opened,
    sessionId,
    activity: await audit().find({ sessionId }).toArray(),
  }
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
    const { answer, frames, opened, sessionId, activity } = await typeIn(ENCRYPTED, SEALED)

    expect(answer).toEqual({ content: [{ type: 'text', text: SEALED }] })
    expect(opened).toEqual([{ teamId: ENCRYPTED.toHexString(), conversationId: sessionId }])
    expect(frames).toEqual([
      { type: 'nuphos-tool-presentation', owner: 'runtime', toolName: 'local_cua' },
    ])
    expect(activity).toMatchObject([{ deviceId: 'mac', outcome: 'ok', command: '' }])
  })

  test('the whole call as its computer opens it goes beside the frame, only sealed', async () => {
    const { opened, sessionId } = await typeIn(ENCRYPTED, SEALED, undefined, CALL)
    const words = await typeIn(ENCRYPTED, SEALED, undefined, TYPED)

    expect(opened).toEqual([
      { teamId: ENCRYPTED.toHexString(), conversationId: sessionId, call: CALL },
    ])
    expect(words.answer.isError).toBe(true)
    expect(words.opened).toEqual([])
    expect((await typeIn(ORDINARY, TYPED, undefined, CALL)).opened).toEqual([undefined])
  })

  test('an encrypted team’s agent is told which computer needs a newer Nuphos', async () => {
    const said = async (...call: Parameters<typeof typeIn>) =>
      (await typeIn(...call)).answer.content[0] as object
    const update = expect.objectContaining({
      text: expect.stringContaining('update Nuphos on it'),
    })

    expect(await said(ENCRYPTED, SEALED, UNSUPPORTED_CLOSE_CODE)).toEqual(update)
    expect(await said(ENCRYPTED, SEALED, 1006)).not.toEqual(update)
    expect(await said(ORDINARY, TYPED, UNSUPPORTED_CLOSE_CODE)).not.toEqual(update)
  })

  test('an encrypted team’s call in words never reaches the computer', async () => {
    const { answer, frames, opened, activity } = await typeIn(ENCRYPTED)

    expect(answer).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining(REFUSED) }],
    })
    expect([frames, opened, activity]).toEqual([[], [], []])
  })

  test('an encrypted team’s commands and terminal input go to the computer sealed', async () => {
    const { userId, sessionId, teamId } = await conversation(ENCRYPTED)
    const turn = { userId, sessionId, teamId, origin: 'user' as const }
    const devices = [{ deviceId: 'mac', label: 'MacBook' }]
    const exec = createLocalExecTool(devices, turn) as Tool
    const terminal = createLocalTerminalTool(devices, turn) as Tool
    const write = { label: 'Type', action: 'write', terminalId: 't-1' }

    commands.length = 0
    for (const refused of [
      await exec.execute({ label: 'Run', command: TYPED }, {}),
      await exec.execute({ label: 'Run', command: SEALED, call: TYPED }, {}),
      await terminal.execute({ ...write, data: TYPED }, {}),
      await terminal.execute({ ...write, data: SEALED, call: TYPED }, {}),
      await terminal.execute({ label: 'Open', action: 'open', cwd: '/srv' }, {}),
    ])
      expect(refused).toEqual({ error: expect.stringContaining(REFUSED) })
    expect(commands).toEqual([])

    expect(await exec.execute({ label: 'Run', command: SEALED, call: CALL }, {})).toEqual({
      stdout: SEALED,
      stderr: '',
      exitCode: 0,
    })
    expect(await terminal.execute({ ...write, data: SEALED }, {})).toEqual({ result: SEALED })
    // Enter on its own says nothing.
    expect(await terminal.execute({ ...write, data: '', call: CALL }, {})).toEqual({
      result: SEALED,
    })
    const e2e = { teamId, conversationId: sessionId }

    expect(commands.map((sent) => sent.e2e)).toEqual([
      { ...e2e, call: CALL },
      e2e,
      { ...e2e, call: CALL },
    ])
    expect(commands[0]!.command).toBe(SEALED)
    expect(commands.slice(1).map(({ command }) => JSON.parse(command).data)).toEqual([
      `${SEALED}\r`,
      '\r',
    ])
  })

  test('any other team sees the call and finds it in the activity of the computer', async () => {
    const { answer, frames, opened, activity } = await typeIn(ORDINARY)

    expect(answer).toEqual({ content: [{ type: 'text', text: TYPED }] })
    expect(opened).toEqual([undefined])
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
