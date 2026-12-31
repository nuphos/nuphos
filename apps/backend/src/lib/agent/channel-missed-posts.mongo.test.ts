// A computer reconnects every few seconds somewhere. What it wakes must read the agents on
// that computer, not every conversation. Against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'
import { OpenAbRpcError } from '@/lib/claude-code-preview/acp-refusal-notice'
import { forgetAuthRefusal, noteTurnSignIn } from '@/lib/claude-code-preview/runtime-auth-refusal'
import { createTeamRuntimeRegistry } from '@/lib/claude-code-preview/team-openab-runtime'
import { AppError } from '@/lib/errors'
import { useChannelChat } from '@/lib/test/doubles/channel-chat'

import type { TeamPreviewClient } from '@/lib/claude-code-preview/team-openab-runtime'

import { wakeMissedPosts, wakeOnRuntime } from './channel-missed-posts'
import { setupAgentIndexes } from './db/events'
import { clearReplyFailed } from './db/participants'
import { agentConversations, agentMessages } from './db/shared'
import { deliverWaitingAnswersOn, onDevice } from './deliver-waiting-answers'
import { noteReplyFailed } from './reply-failed'
import { settleSignInRequests } from './sign-in-settle'

const TEAM = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const OTHERS = 300
// Two agents on one other computer, both behind on a channel; the first is being moved.
const MOVING = `${TEAM}-moving`
const WAITING = `${TEAM}-waiting`
const CHANNEL = `${TEAM}-channel`
// On a third computer: an agent on its first Claude Code, one on a second, signed-out one, and
// one on the first in another team, each behind on a channel of its team.
const OTHER_TEAM = new ObjectId().toHexString()
const FIRST = `${TEAM}-first`
const SECOND = `${TEAM}-second`
const ELSEWHERE = `${OTHER_TEAM}-first`
const MINI = `local_${OWNER}_mini`
const MINI_CHANNEL = `${TEAM}-mini-channel`
const OTHER_CHANNEL = `${OTHER_TEAM}-channel`
// On a fourth computer: one agent behind on another Bot's post, one behind on only its own.
const STUDIO = `local_${OWNER}_studio`
const HEARS = `${TEAM}-hears`
const ALONE = `${TEAM}-alone`
const BOTS_CHANNEL = `${TEAM}-bots-channel`
const OWN_CHANNEL = `${TEAM}-own-channel`
// On a fifth computer: two Bots on a Claude Code whose sign-in expired, behind on a channel.
const AIR = `local_${OWNER}_air`
const SIGNED_OUT = [`${TEAM}-signed-out-a`, `${TEAM}-signed-out-b`]
const AIR_CHANNEL = `${TEAM}-air-channel`
// On a sixth computer: a Bot whose conversation grew too long for its model (#6296).
const LAPTOP = `local_${OWNER}_laptop`
const TOO_LONG = `${TEAM}-too-long`
const LAPTOP_CHANNEL = `${TEAM}-laptop-channel`
// Two Bots on a runtime that connects, but takes no prompt in time.
const SLOW = `${TEAM}-slow-runtime`
const STUCK = [`${TEAM}-stuck-a`, `${TEAM}-stuck-b`]
const SLOW_CHANNEL = `${TEAM}-slow-channel`
const woken: string[] = []
// Whether each wake waits for a running turn to end, as an agent's post does online.
const fromAgent = new Map<string, boolean>()

useChannelChat({
  notifyAgent: async (channel, sessionId, byAgent) => {
    if (sessionId === MOVING)
      throw new AppError(409, 'runtime_moving', 'This conversation is being moved.')
    woken.push(sessionId)
    fromAgent.set(sessionId, byAgent)
    // Its turn is refused for the sign-in; the post stays unread, so the next wake has it again.
    if (SIGNED_OUT.includes(sessionId))
      await noteTurnSignIn(
        TEAM,
        AIR,
        Promise.reject(
          new OpenAbRpcError(
            '**Internal Error** (code: -32603)\nInternal error: Failed to authenticate: OAuth session expired and could not be refreshed',
            -32603,
          ),
        ),
      ).catch(() => undefined)
    // Every turn of it fails as too long, and the post stays unread.
    if (sessionId === TOO_LONG)
      await noteReplyFailed(
        channel.sessionId,
        sessionId,
        new OpenAbRpcError(
          '**Internal Error** (code: -32603)\nInternal error: The total text input size exceeds 8 MB',
          -32603,
        ),
      )
  },
})

/** Documents the server read while `run` ran. */
async function documentsRead(run: () => Promise<unknown>): Promise<number> {
  const scanned = async () =>
    Number((await db().admin().serverStatus()).metrics.queryExecutor.scannedObjects)
  const before = await scanned()

  await run()

  return (await scanned()) - before
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('a computer reconnecting', () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
    await agentConversations().insertMany(
      Array.from({ length: OTHERS + 2 }, (_, i) => ({
        sessionId: `${TEAM}-${String(i)}`,
        teamId: TEAM,
        userId: OWNER,
        title: 'chat',
        // Two on this computer, one of them in a session of its own; the rest elsewhere.
        runtimeId:
          i === 0
            ? `local_${OWNER}_mac`
            : i === 1
              ? `local_${OWNER}_mac_2`
              : `local_${OWNER}_pc-${String(i)}`,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })) as never,
    )
    await agentConversations().insertMany([
      ...[MOVING, WAITING].map((sessionId) => ({
        sessionId,
        teamId: TEAM,
        userId: OWNER,
        title: 'agent',
        runtimeId: `local_${OWNER}_box`,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      {
        sessionId: CHANNEL,
        teamId: TEAM,
        userId: OWNER,
        title: 'channel',
        kind: 'channel',
        agentSessionIds: [MOVING, WAITING],
        agentReadIndex: { [MOVING]: 0, [WAITING]: 0 },
        messageCount: 2,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      },
    ] as never)
    const behind = (sessionId: string, teamId: string, agentSessionIds: string[]) => ({
      sessionId,
      teamId,
      userId: OWNER,
      title: 'channel',
      kind: 'channel',
      agentSessionIds,
      agentReadIndex: Object.fromEntries(agentSessionIds.map((id) => [id, 0])),
      messageCount: 2,
      lastActiveAt: new Date(),
      createdAt: new Date(),
    })

    await agentConversations().insertMany([
      ...(
        [
          [FIRST, TEAM, MINI],
          [SECOND, TEAM, `${MINI}_claude-code_second`],
          [ELSEWHERE, OTHER_TEAM, MINI],
        ] as const
      ).map(([sessionId, teamId, runtimeId]) => ({
        sessionId,
        teamId,
        userId: OWNER,
        title: 'agent',
        runtimeId,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      behind(MINI_CHANNEL, TEAM, [FIRST, SECOND]),
      behind(OTHER_CHANNEL, OTHER_TEAM, [ELSEWHERE]),
    ] as never)
    // A person's post neither agent got while their computer was away.
    await agentMessages().insertMany(
      [CHANNEL, MINI_CHANNEL, OTHER_CHANNEL].map((sessionId) => ({
        sessionId,
        userId: OWNER,
        messageId: 'missed',
        index: 1,
        role: 'user',
        parts: [{ type: 'text', text: 'Anyone there?' }],
        metadata: {
          version: 1,
          source: 'nuphos',
          sender: { type: 'user', id: OWNER, displayName: 'Ada' },
          sentAt: new Date().toISOString(),
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as never,
    )
    await agentConversations().insertMany([
      ...[HEARS, ALONE].map((sessionId) => ({
        sessionId,
        teamId: TEAM,
        userId: OWNER,
        title: 'agent',
        runtimeId: STUDIO,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      behind(BOTS_CHANNEL, TEAM, [HEARS]),
      behind(OWN_CHANNEL, TEAM, [ALONE]),
      ...SIGNED_OUT.map((sessionId) => ({
        sessionId,
        teamId: TEAM,
        userId: OWNER,
        title: 'agent',
        runtimeId: AIR,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      behind(AIR_CHANNEL, TEAM, SIGNED_OUT),
      {
        sessionId: TOO_LONG,
        teamId: TEAM,
        userId: OWNER,
        title: 'agent',
        runtimeId: LAPTOP,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      },
      behind(LAPTOP_CHANNEL, TEAM, [TOO_LONG]),
      ...STUCK.map((sessionId) => ({
        sessionId,
        teamId: TEAM,
        userId: OWNER,
        title: 'agent',
        runtimeId: SLOW,
        lastActiveAt: new Date(),
        createdAt: new Date(),
      })),
      behind(SLOW_CHANNEL, TEAM, STUCK),
    ] as never)
    await agentMessages().insertMany(
      [AIR_CHANNEL, LAPTOP_CHANNEL, SLOW_CHANNEL].map((sessionId) => ({
        sessionId,
        userId: OWNER,
        messageId: 'missed',
        index: 1,
        role: 'user',
        parts: [{ type: 'text', text: 'Anyone there?' }],
        metadata: {
          version: 1,
          source: 'nuphos',
          sender: { type: 'user', id: OWNER, displayName: 'Ada' },
          sentAt: new Date().toISOString(),
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as never,
    )
    // Posts by agents only: another Bot's in one channel, the reader's own in the other.
    await agentMessages().insertMany(
      (
        [
          [BOTS_CHANNEL, `${TEAM}-bravo`],
          [OWN_CHANNEL, ALONE],
        ] as const
      ).map(([sessionId, author]) => ({
        sessionId,
        userId: OWNER,
        messageId: 'missed',
        index: 1,
        role: 'user',
        parts: [{ type: 'text', text: 'Handing this over.' }],
        metadata: {
          version: 1,
          source: 'agent.thread',
          sourceSessionId: author,
          sender: { type: 'agent', id: author, displayName: 'Bravo' },
          sentAt: new Date().toISOString(),
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      })) as never,
    )
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: { $in: [TEAM, OTHER_TEAM] } })
    await agentMessages().deleteMany({
      sessionId: {
        $in: [
          CHANNEL,
          MINI_CHANNEL,
          OTHER_CHANNEL,
          BOTS_CHANNEL,
          OWN_CHANNEL,
          AIR_CHANNEL,
          LAPTOP_CHANNEL,
          SLOW_CHANNEL,
        ],
      },
    })
    await forgetAuthRefusal(TEAM, AIR)
    await closeDb()
  })

  test('finds the agents on that computer and no others', async () => {
    const found = await agentConversations().find(onDevice(OWNER, 'mac')).toArray()

    expect(found.map(({ sessionId }) => sessionId).sort((a, b) => a.localeCompare(b))).toEqual([
      `${TEAM}-0`,
      `${TEAM}-1`,
    ])
  })

  test('reads the agents on that computer, not every conversation', async () => {
    expect(await documentsRead(() => wakeMissedPosts(onDevice(OWNER, 'mac')))).toBeLessThan(10)
    expect(await documentsRead(() => deliverWaitingAnswersOn(onDevice(OWNER, 'mac')))).toBeLessThan(
      10,
    )
  })

  // #4831: one agent being moved stopped the wake for every agent after it.
  test('an agent being moved does not keep the others on its computer from waking', async () => {
    await wakeMissedPosts(onDevice(OWNER, 'box'))

    expect(woken).toEqual([WAITING])
  })

  // A connection to one runtime on a computer woke every agent there, in every team, so each
  // connection to a signed-in Claude Code retried the Bots on a signed-out one.
  test('a runtime answering wakes only its own agents, in its team', async () => {
    woken.length = 0
    await wakeOnRuntime(TEAM, {
      runtimeId: MINI,
      url: 'nuphos-device://runtime',
      authKey: 'transport',
      local: { userId: OWNER, deviceId: 'mini' },
    })

    expect(woken).toEqual([FIRST])
  })

  // #5454: every post wakes the other agents online, so one missed while away does too.
  test('another Bot’s missed post wakes the agent, to wait for its turn; its own does not', async () => {
    woken.length = 0
    await wakeMissedPosts({ teamId: TEAM, runtimeId: STUDIO })

    expect(woken).toEqual([HEARS])
    expect(fromAgent.get(HEARS)).toBe(true)
  })

  // Each connection to a Claude Code whose sign-in expired woke its Bots on the post they could
  // not answer, and their refused turns left it unread for the next one: a computer reconnecting
  // every few minutes retried them without end.
  test('a signed-out runtime’s Bots fail once, not on every reconnect, until it signs in', async () => {
    woken.length = 0
    const reconnect = () =>
      wakeOnRuntime(TEAM, {
        runtimeId: AIR,
        url: 'nuphos-device://runtime',
        authKey: 'transport',
        local: { userId: OWNER, deviceId: 'air' },
      })

    for (let i = 0; i < 3; i++) {
      await reconnect()
      await wakeMissedPosts(onDevice(OWNER, 'air'))
    }

    expect(woken).toEqual(SIGNED_OUT)

    woken.length = 0
    await forgetAuthRefusal(TEAM, AIR)
    await reconnect()

    expect(woken).toEqual(SIGNED_OUT)
  })

  // Signing in again is the moment the Bots can answer, so it wakes them for what they missed,
  // without waiting for the computer's next reconnect (#5915).
  test('a completed sign-in wakes the runtime’s Bots for what they missed, at once', async () => {
    await wakeOnRuntime(TEAM, {
      runtimeId: AIR,
      url: 'nuphos-device://runtime',
      authKey: 'transport',
      local: { userId: OWNER, deviceId: 'air' },
    })
    woken.length = 0
    await settleSignInRequests(TEAM, AIR)
    for (let i = 0; i < 20 && woken.length < SIGNED_OUT.length; i++) await Bun.sleep(50)

    expect(woken).toEqual(SIGNED_OUT)
  })

  // A conversation too long for its model fails every turn, and its post stays unread: each
  // reconnect, on every backend replica, woke it to fail again, without end (#6296).
  test('a Bot too long for its model fails once, not on every reconnect, until it can answer', async () => {
    woken.length = 0
    for (let i = 0; i < 3; i++) await wakeMissedPosts({ teamId: TEAM, runtimeId: LAPTOP })

    expect(woken).toEqual([TOO_LONG])

    // Its couldn't-reply record goes once it answers there, or a move wakes it.
    woken.length = 0
    await clearReplyFailed(LAPTOP_CHANNEL, TOO_LONG)
    await wakeMissedPosts({ teamId: TEAM, runtimeId: LAPTOP })

    expect(woken).toEqual([TOO_LONG])
  })

  // A turn that timed out left its post unread, and the backend replaced the silent connection,
  // which woke the same Bots for the same post to time out again, without end.
  test('replacing a connection that stopped answering does not wake the Bots again', async () => {
    woken.length = 0
    const wakes: Promise<void>[] = []
    const retireHandlers: (() => void)[] = []
    const registry = createTeamRuntimeRegistry(
      async () =>
        ({
          initialize: async () => ({
            agentCapabilities: {
              _meta: { 'dev.openab/permissionRelay': true, 'dev.openab/sessionAuthority': 2 },
            },
          }),
          onClosed: () => {},
          // What the client does when a prompt times out on a silent connection.
          onRetired: (handler: () => void) => {
            retireHandlers.push(handler)
          },
        }) as unknown as TeamPreviewClient,
      (teamId, endpoint) => {
        wakes.push(wakeOnRuntime(teamId, endpoint))
      },
    )
    const connect = async () => {
      await registry.acquire(TEAM, { runtimeId: SLOW, url: 'ws://slow/acp', authKey: 'k' })
      await Promise.all(wakes)
    }

    await connect()
    expect(woken).toEqual(STUCK)

    // Each woken turn times out; the cap only ends the loop this test is about.
    for (let turn = 0; turn < woken.length && turn < 8; turn++) {
      for (const retire of retireHandlers.splice(0)) retire()
      await connect()
    }

    expect(woken).toEqual(STUCK)
  })
})
