// Whose Full Access switch a shared thread's turn runs under, against the real store.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { ObjectId } from 'mongodb'

import { setFullAccess, startMode, turnFullAccess } from '@/lib/agent/auto-mode/store'
import { closeDb, connectDb } from '@/lib/db'
import { mintPrincipal, requirePerson } from '@/lib/identity/principal'

import { handleOpenAbPermissionRequest } from './openab-permission-bridge'

const id = () => new ObjectId().toHexString()
const [owner, member, other] = [id(), id(), id()]

/** `/nuphos full-access` and `/nuphos auto`, as the Discord command saves them. */
const choose = (sessionId: string, userId: string, enabled: boolean) =>
  setFullAccess(
    { sessionId, ownerUserId: owner },
    requirePerson(mintPrincipal('chat', userId)),
    enabled,
  )

/** Whether a turn `sender` sends shows an approval card for a command. */
async function asks(sessionId: string, sender: string): Promise<boolean> {
  let asked = false

  await handleOpenAbPermissionRequest(
    {
      userId: sender,
      conversationOwnerUserId: owner,
      conversationId: sessionId,
      request: {
        sessionId: 'runtime',
        toolCall: { toolCallId: id(), title: 'rm -rf build' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      },
      emit: (frame) => {
        if (frame.type === 'tool-approval-request') asked = true
      },
      handleTool: () => undefined,
    },
    {
      // The real switch; only the card's wait is replaced.
      turnFullAccess,
      registerWait: async (args) => ({ ...args, waitId: 'wait', createdAt: 0 }),
      awaitDecision: async () => ({ timedOut: true as const }),
    },
  )

  return asked
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Full Access of a turn in a shared thread', () => {
  beforeAll(connectDb)
  afterAll(closeDb)

  test('a member’s own switch covers their turns and nobody else’s', async () => {
    const thread = id()

    await startMode(thread, owner, 'ask')
    await choose(thread, member, true)

    expect(await asks(thread, member)).toBe(false)
    expect(await asks(thread, owner)).toBe(true)
    expect(await asks(thread, other)).toBe(true)

    await choose(thread, member, false)
    expect(await asks(thread, member)).toBe(true)
  })

  test('a row nobody chose does not give a member Full Access', async () => {
    const thread = id()

    await startMode(thread, owner, 'ask')
    await startMode(thread, member, 'source-default')

    expect(await asks(thread, member)).toBe(true)
  })

  test('a member’s switch set somewhere else than Discord changes nothing', async () => {
    const thread = id()

    await startMode(thread, owner, 'ask')
    await setFullAccess(
      { sessionId: thread, ownerUserId: owner },
      requirePerson(mintPrincipal('session', member)),
      true,
    )

    expect(await asks(thread, member)).toBe(true)
  })

  test('the owner’s Full Access covers every sender, whatever they chose', async () => {
    const thread = id()

    await startMode(thread, owner, 'source-default')
    await choose(thread, member, false)

    expect(await asks(thread, member)).toBe(false)
    expect(await asks(thread, other)).toBe(false)
  })
})
