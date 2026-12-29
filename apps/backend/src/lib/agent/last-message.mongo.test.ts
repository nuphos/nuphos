// A chat row previews the chat's newest post, stored the way a Bot's posts are, against a
// real MongoDB: the unit test store ignores sort, so only here does the order count.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { agentConversations, agentMessages, appendConversationMessages } from './db'
import { lastMessage } from './last-message'

const TEAM = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const channel = { sessionId: `${TEAM}-chat`, userId: OWNER, teamId: TEAM, kind: 'channel' }

const post = (text: string, sender: { type: 'user' | 'agent' | 'system'; id: string }) =>
  appendConversationMessages({
    ...channel,
    messages: [
      {
        id: new ObjectId().toHexString(),
        role: 'user',
        parts: [{ type: 'text', text }],
        metadata: {
          version: 1,
          sender: { ...sender, displayName: 'Bot' },
          source:
            sender.type === 'user'
              ? 'nuphos'
              : sender.type === 'agent'
                ? 'agent.thread'
                : 'agent.resource',
          sentAt: new Date().toISOString(),
        },
      },
    ],
  })

describe.skipIf(!process.env.TEST_MONGODB_URI)('lastMessage', () => {
  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertOne({
      ...channel,
      title: '',
      firstMessage: 'New chat',
      createdAt: new Date(),
      lastActiveAt: new Date(),
    } as never)
  })

  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: channel.sessionId })
    await agentConversations().deleteMany({ teamId: TEAM })
    await closeDb()
  })

  test('a Bot that posts twice in one turn previews its second post', async () => {
    await post('First post', { type: 'agent', id: 'bot' })
    await post('Second post', { type: 'agent', id: 'bot' })
    // The turn goes on: a wake-up from the channel is not something anyone said.
    await post('New messages in a Nuphos channel', { type: 'system', id: 'channel:x' })

    expect(await lastMessage(channel, 'bot')).toEqual({ text: 'Second post' })
  })

  // The Bot widgets show a 1:1 chat's preview as the Bot's post unless it is `mine` (#6570).
  test("a Bot's channel post after the viewer's message previews the Bot's, and a follow-up is the viewer's", async () => {
    await post('Can you check the build?', { type: 'user', id: 'viewer' })
    await post('The build is green.', { type: 'agent', id: 'bot' })

    expect(await lastMessage(channel, 'viewer')).toEqual({ text: 'The build is green.' })

    await post('Thanks!', { type: 'user', id: 'viewer' })

    expect(await lastMessage(channel, 'viewer')).toEqual({ text: 'Thanks!', mine: true })
  })

  // A computer seals an agent's reply chunk by chunk; the client opens and cuts it (#7147).
  test('a sealed post previews as its leading whole envelopes, never cut inside one or rewritten', async () => {
    const envelope = `e2e1.1.${'A_b-'.repeat(30)}`
    const two = envelope + envelope

    await post(two, { type: 'agent', id: 'bot' })

    expect(await lastMessage(channel, 'viewer')).toEqual({ text: two })

    // Longer than a preview reads: the envelope it would cut is left out.
    await post(envelope.repeat(40), { type: 'agent', id: 'bot' })

    expect(await lastMessage(channel, 'viewer')).toEqual({
      text: envelope.repeat(Math.floor(4096 / envelope.length)),
    })

    // A typed answer's record names the conversation that opens it.
    await post(`sealed-for:7b1c9a52-3d4e-4f60-8a71-92b3c4d5e6f7:${envelope}`, {
      type: 'user',
      id: 'viewer',
    })

    expect(await lastMessage(channel, 'viewer')).toEqual({
      text: `sealed-for:7b1c9a52-3d4e-4f60-8a71-92b3c4d5e6f7:${envelope}`,
      mine: true,
    })
    await post(`sealed-for:7b1c9a52-3d4e-4f60-8a71-92b3c4d5e6f7:${envelope.repeat(40)}`, {
      type: 'user',
      id: 'viewer',
    })
    const cut = (await lastMessage(channel, 'viewer'))!.text

    expect(cut).toBe(
      `sealed-for:7b1c9a52-3d4e-4f60-8a71-92b3c4d5e6f7:${envelope.repeat(Math.floor(4048 / envelope.length))}`,
    )

    // One envelope too long to preview leaves nothing, not a name alone.
    await post(`sealed-for:7b1c9a52-3d4e-4f60-8a71-92b3c4d5e6f7:e2e1.1.${'A'.repeat(5000)}`, {
      type: 'user',
      id: 'viewer',
    })

    expect(await lastMessage(channel, 'viewer')).toEqual({ text: '', mine: true })
  })
})
