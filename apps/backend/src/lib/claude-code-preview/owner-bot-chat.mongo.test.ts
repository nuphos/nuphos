// A connected channel's record looks like a Bot's 1:1 chat, but the people in Slack or
// Telegram are in it. Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at
// the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { slackChannelMappings } from '@/lib/slack/agent-bot/collections'
import { bringExternalChatBot, ensureExternalChat } from '@/lib/slack/external-chats'

import { wokenInOwnerBotChat } from './owner-bot-chat'
import { ownerQuestionHint } from './preview-tools/owner-question'

const TEAM = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const BOT = `${TEAM}-bot`
const OWN_CHAT = `${TEAM}-own-chat`
const SLACK = { slackWorkspaceId: `W${TEAM}`, slackChannelId: 'C1' }

const woken = (channelId: string) =>
  wokenInOwnerBotChat({ channelIds: [channelId], agentSessionId: BOT, ownerUserId: OWNER })

async function hint(channelId: string) {
  const channel = await agentConversations().findOne({ sessionId: channelId })
  const self = await agentConversations().findOne({ sessionId: BOT })

  return ownerQuestionHint({ sessionId: BOT } as never, channel!, self!, 'Should I deploy it?')
}

describe.skipIf(!process.env.TEST_MONGODB_URI)(
  "a connected channel is not the owner's chat",
  () => {
    let connected = ''

    beforeAll(async () => {
      await connectDb()
      const bot = { sessionId: BOT, teamId: TEAM, userId: OWNER, avatar: '07-ada' }
      const chat = { sessionId: OWN_CHAT, teamId: TEAM, userId: OWNER, kind: 'channel' }

      await agentConversations().insertMany([bot, { ...chat, agentSessionIds: [BOT] }] as never)
      await slackChannelMappings().insertOne({ ...SLACK, teamId: TEAM } as never)
      // The Bot's owner connects the channel and puts their Bot in it.
      connected = await ensureExternalChat({ ...SLACK, teamId: TEAM }, OWNER, '#general')
      expect(await bringExternalChatBot(connected, BOT, OWNER)).toBe(true)
    })
    afterAll(async () => {
      await agentConversations().deleteMany({ teamId: TEAM })
      await slackChannelMappings().deleteMany({ teamId: TEAM })
      await closeDb()
    })

    test('the owner is asked in their own chat with the Bot, not in the channel', async () => {
      expect(await woken(OWN_CHAT)).toBe(true)
      expect(await woken(connected)).toBe(false)
    })

    test('only their own chat gets the hint to ask with a card', async () => {
      expect(await hint(OWN_CHAT)).toBeString()
      expect(await hint(connected)).toBeUndefined()
    })
  },
)
