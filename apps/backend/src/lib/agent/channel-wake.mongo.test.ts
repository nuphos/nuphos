// The channel wake against a real MongoDB: a post with files at the head of a Bot's
// unread page must not freeze its cursor (#6460). Runs when TEST_MONGODB_URI is set.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { channelNoticeSender, withChannelPosts } from './channel-wake'
import { channelNotice } from './db/channel-notes'
import { readChannelMessages } from './db/channels'
import { agentConversations, agentMessages } from './db/shared'

const run = new ObjectId().toHexString()
const channelId = `chan-${run}`
const bot = `bot-${run}`
const owner = `owner-${run}`
const sender = { type: 'user', id: 'person', displayName: 'Person' }
const upload = { type: 'transfer-upload', groupId: 'screenshot', status: 'ready', files: [] }

let count = 0

async function post(text: string, withFile = false) {
  await agentMessages().insertOne({
    sessionId: channelId,
    userId: owner,
    index: count,
    messageId: `m${String(count)}`,
    role: 'user',
    parts: [{ type: 'text', text }, ...(withFile ? [upload] : [])],
    metadata: { version: 1, sender, source: 'nuphos', sentAt: new Date().toISOString() },
  } as never)
  count++
  await agentConversations().updateOne({ sessionId: channelId }, { $set: { messageCount: count } })
}

// One wake: the notice is built, its posts are shown, and the turn is handed over.
async function wake() {
  const channel = (await agentConversations().findOne({ sessionId: channelId }))!
  const notice = {
    source: 'agent.resource',
    metadata: channelNoticeSender('team', channel, 'chan'),
    renderedText: channelNotice(channel),
  }
  const { messages, markRead } = await withChannelPosts(bot, owner, [notice])

  await markRead()

  return messages[0]?.renderedText ?? ''
}

describe.skipIf(!process.env.TEST_MONGODB_URI)(
  'a channel wake with a file at the head of the page',
  () => {
    beforeAll(async () => {
      await connectDb()
      await agentConversations().insertMany(
        [channelId, bot].map((sessionId) => ({
          sessionId,
          userId: owner,
          teamId: 'team',
          title: sessionId,
          firstMessage: '',
          messageCount: 0,
          createdAt: new Date(),
          lastActiveAt: new Date(),
          ...(sessionId === channelId
            ? { kind: 'channel', agentSessionIds: [bot], agentReadIndex: { [bot]: -1 } }
            : {}),
        })) as never,
      )
    })

    afterAll(async () => {
      await agentMessages().deleteMany({ sessionId: channelId })
      await agentConversations().deleteMany({ sessionId: { $in: [channelId, bot] } })
      await closeDb()
    })

    test('every wake shows only what is new, and the Bot reaches the newest post', async () => {
      await post('older')
      expect(await wake()).toContain('older')
      // The screenshot is the oldest unread post, as in #6460.
      await post('screenshot', true)
      await post('first after')

      for (let round = 0; round < 3; round++) {
        const shown = await wake()

        expect(shown).toContain(round === 0 ? 'screenshot' : `new ${String(round)}`)
        await post(`new ${String(round + 1)}`)
      }
      // More than a page was posted behind the screenshot while the Bot was away.
      await post('screenshot again', true)
      for (let i = 0; i < 60; i++) await post(`burst ${String(i)}`)
      const seen: string[] = []

      for (let round = 0; round < 3 && !seen.includes('burst 59'); round++)
        seen.push(...((await wake()).match(/burst \d+/g) ?? []))
      expect(seen).toContain('burst 59')
      expect(new Set(seen).size).toBe(seen.length)
      // Nothing is left unread, and the files of a shown post are still reachable.
      const channel = (await agentConversations().findOne({ sessionId: channelId }))!

      expect(channel.agentReadIndex?.[bot]).toBe(count - 1)
      expect(await wake()).toBe('')
      expect(
        (await readChannelMessages(channel, bot, owner, false, { before: 2, limit: 1 })).messages,
      ).toMatchObject([{ uploads: ['screenshot'] }])
    })

    // The runtime refuses a prompt over 1 MiB, and a refused wake leaves its posts unread: one
    // such post carried whole would fail this wake and every later one.
    test('a wake names a post too long to carry, and the Bot reads it whole', async () => {
      const long = `start ${'x'.repeat(1_200_000)} end`

      await post('before it')
      await post(long)
      await post('after it')
      const shown = await wake()

      expect(shown.length).toBeLessThan(100_000)
      expect(shown).toContain('before it')
      expect(shown).toContain('after it')
      expect(shown).toContain(`"index": ${String(count - 2)}`)
      expect(shown).toContain(`call channel_read with before ${String(count - 1)} and limit 1`)
      const channel = (await agentConversations().findOne({ sessionId: channelId }))!
      const history = { before: count - 1, limit: 1 }
      const { messages } = await readChannelMessages(channel, bot, owner, false, history)

      expect(messages[0]?.text).toContain(long)
    })

    test('a wake whose posts do not fit together shows the newest and names the rest', async () => {
      const first = count

      for (let i = 0; i < 40; i++) await post('長'.repeat(19_000))
      await post('what do you think?')
      const shown = await wake()

      // As the runtime counts it, with room left for the rest of the turn.
      expect(Buffer.byteLength(JSON.stringify(shown))).toBeLessThan(600 * 1024)
      expect(shown).toContain('what do you think?')
      expect(shown).toContain('長'.repeat(19_000))
      for (let index = first; index < count; index++)
        expect(shown).toContain(`"index": ${String(index)},`)
      expect(shown).toContain(`call channel_read with before ${String(first + 1)} and limit 1`)
      expect(await wake()).toBe('')
    })
  },
)
