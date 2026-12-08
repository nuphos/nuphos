// Two Tasks handing over the same screen leave one Inbox card, and answering it finds the
// other. Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { getConversations } from './conversations-list'
import { cardsOnSameScreen } from './one-card-per-desktop'
import { agentConversations } from './shared'

const TEAM = new ObjectId().toHexString()
const OTHER_TEAM = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const STRANGER = new ObjectId().toHexString()

const task = (sessionId: string, minute: number, extra: Record<string, unknown> = {}) => ({
  sessionId: `${TEAM}-${sessionId}`,
  teamId: TEAM,
  userId: OWNER,
  title: sessionId,
  lastActiveAt: new Date(2026, 11, 5, 1, minute),
  createdAt: new Date(2026, 11, 5, 1, minute),
  inputRequests: [
    {
      id: `${sessionId}-card`,
      category: 'computer',
      question: 'Sign in',
      status: 'open',
      askedAt: new Date(2026, 11, 5, 1, minute),
      desktop: { deviceId: 'mac', display: 0, title: 'Mac' },
    },
  ],
  ...extra,
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('one computer card per screen', () => {
  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertMany([
      task('first', 1),
      task('second', 2),
      // Not the same screen, the same screen of another owner, and of another team.
      task('other-display', 3, {
        inputRequests: [
          {
            ...task('x', 3).inputRequests[0],
            id: 'od',
            desktop: { deviceId: 'mac', display: 1, title: 'Mac' },
          },
        ],
      }),
      task('strangers', 4, { userId: STRANGER }),
      task('other-team', 5, { teamId: OTHER_TEAM }),
    ] as never)
  })
  afterAll(async () => {
    await agentConversations().deleteMany({
      sessionId: {
        $in: ['first', 'second', 'other-display', 'strangers', 'other-team'].map(
          (id) => `${TEAM}-${id}`,
        ),
      },
    })
    await closeDb()
  })

  test('the Inbox lists the oldest card of the screen, and any card of another screen or owner', async () => {
    const { conversations } = await getConversations(OWNER, {
      teamId: TEAM,
      scope: 'team',
      pendingDecision: true,
      archived: 'exclude',
      limit: 100,
    })

    expect(conversations.map((row) => row.sessionId).sort((a, b) => a.localeCompare(b))).toEqual([
      `${TEAM}-first`,
      `${TEAM}-other-display`,
      `${TEAM}-strangers`,
    ])
  })

  test("answering finds only the owner's cards of that screen in the same team", async () => {
    const [first] = await agentConversations()
      .find({ sessionId: `${TEAM}-first` })
      .toArray()

    expect(
      (await cardsOnSameScreen(first as never, { deviceId: 'mac', display: 0, title: 'Mac' })).map(
        (card) => [card.conversation.sessionId, card.requestId],
      ),
    ).toEqual([[`${TEAM}-second`, 'second-card']])
  })
})
