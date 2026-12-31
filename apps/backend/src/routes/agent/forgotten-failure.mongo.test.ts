// A turn that fails and makes the backend forget the session must still say why after a
// reload. Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { setConversationPreviewAttachment } from '@/lib/agent/db/conversations-runtime'
import { agentConversations } from '@/lib/agent/db/shared'
import { OpenAbRpcError } from '@/lib/claude-code-preview/openab-acp-errors'
import { FIXED_REASON } from '@/lib/claude-code-preview/forgotten-failure'
import { promptFailure } from '@/lib/claude-code-preview/prompt-failure'
import { rememberRuntimeState } from '@/lib/claude-code-preview/runtime-state-store'
import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { serializeConversationList } from './conversations-list-view'

const TEAM = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const BOT = `${TEAM}-bot`
const attachment = { openabSessionId: `openab-${TEAM}`, runtimeUrl: 'ws://runtime.invalid/acp' }
const lost = new OpenAbRpcError(
  '**Internal Error** (code: -32603)\nInternal error\n> Session not found',
  -32603,
)

// What a reload gets: the stored conversation, listed again.
async function listed() {
  const stored = await agentConversations().findOne({ sessionId: BOT })
  const [row] = await serializeConversationList(
    [stored!],
    { id: OWNER, userId: OWNER } as never,
    TEAM,
    'en',
  )

  return row!.runtimeState as { phase?: string; lastOutcome?: unknown }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('a failure that forgets the session', () => {
  beforeAll(async () => {
    await connectDb()
    await teams().insertOne({
      _id: new ObjectId(TEAM),
      name: TEAM,
      slug: TEAM,
      members: [],
    } as never)
    await agentConversations().insertOne({
      sessionId: BOT,
      teamId: TEAM,
      userId: OWNER,
      avatar: '07-ada',
      messageCount: 2,
      createdAt: new Date(),
      lastActiveAt: new Date(),
      claudeCodePreview: attachment,
    } as never)
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: TEAM })
    await teams().deleteOne({ _id: new ObjectId(TEAM) })
    await closeDb()
  })

  test('is still listed after the session is forgotten', async () => {
    rememberRuntimeState(
      TEAM,
      attachment.openabSessionId,
      {
        state: 'idle',
        schemaVersion: 2,
        phase: 'failed',
        label: 'Failed',
        actions: { send: true, cancel: false, steer: false },
        lastOutcome: { error: { message: lost.message } },
        epoch: 'runtime-1',
        revision: 1,
      },
      BOT,
    )
    expect((await listed()).phase).toBe('failed')

    await promptFailure(lost, {
      conversationId: BOT,
      teamId: TEAM,
      openabSessionId: attachment.openabSessionId,
    })

    expect(
      (await agentConversations().findOne({ sessionId: BOT }))?.claudeCodePreview,
    ).toBeUndefined()
    expect(await listed()).toMatchObject({
      phase: 'failed',
      lastOutcome: { error: { message: expect.stringContaining('Session not found') } },
    })
  })

  test('is gone once a later turn opens a session', async () => {
    await setConversationPreviewAttachment(BOT, TEAM, {
      ...attachment,
      openabSessionId: `openab-next-${TEAM}`,
    })

    expect((await listed()).phase).not.toBe('failed')
  })

  test('is not shown over a session an older backend attached', async () => {
    // It does not know the field, so its attach leaves it behind.
    await agentConversations().updateOne(
      { sessionId: BOT },
      {
        $set: {
          forgottenFailure: lost.message,
          claudeCodePreview: { ...attachment, openabSessionId: `openab-old-${TEAM}` },
        },
      },
    )

    expect((await listed()).phase).not.toBe('failed')
  })

  test.each(['enabling', 'on'])('stores the reason by team setting: %s', async (state) => {
    await teams().updateOne(
      { _id: new ObjectId(TEAM) },
      { $set: { encryption: { state: state as 'on', since: new Date() } } },
    )
    await setConversationPreviewAttachment(BOT, TEAM, attachment)

    await promptFailure(lost, {
      conversationId: BOT,
      teamId: TEAM,
      openabSessionId: attachment.openabSessionId,
    })

    expect((await agentConversations().findOne({ sessionId: BOT }))?.forgottenFailure).toBe(
      FIXED_REASON,
    )
  })
})
