// What the everyday and admin shots add to the scene: a morning in the online Bot's direct chat,
// a question it waits on, times on every chat that read the same in each run, the team's Box and
// its Slack workspace.
import { instaboxMachines } from '../e2e/instabox-stub.ts'

import { connect, inDb } from './api.ts'
import { seedSlack } from './seed-slack.ts'
import { scene } from './seed.ts'

import type { ShotsStack } from './stack.ts'

export const everyday = {
  ask: 'Draft a short welcome note for teammates joining Acme Studio.',
  reply:
    'Here is a draft: "Welcome to Acme Studio! Your first week starts with a tour of the website redesign, and Ben is your go-to person for questions."',
  question: {
    id: 'docs-question-publish',
    category: 'approval',
    question: 'Publish the new pricing page today?',
    body: 'The copy and the plan table are ready on the preview. Publishing replaces the live page for every visitor.',
    options: ['Publish now', 'Wait for Ben’s review'],
  },
} as const

type Ids = { teamId: string; adaId: string; benId: string; botId: string; directId?: string }

/** Seeds it all; the returned function takes the Box offline. */
export async function seedEveryday(stack: ShotsStack, now: Date, token: string, ids: Ids) {
  inDb(
    stack,
    `
    const at = (minutes) => new Date(Date.parse(args.now) - minutes * 60_000)
    const chats = db.collection('agent_conversations')
    // Chats made during the run would read the time of day it ran, after the stopped clock.
    for (const field of ['createdAt', 'updatedAt', 'lastActiveAt', 'transcriptUpdatedAt'])
      await chats.updateMany({ teamId: args.teamId, [field]: { $gt: at(0) } }, { $set: { [field]: at(240) } })
    const direct = await chats.findOne({ sessionId: args.directId })
    const posts = [
      [24, { type: 'user', id: args.adaId, displayName: args.adaName }, args.ask],
      [23, { type: 'agent', id: args.botId, displayName: args.bot }, args.reply],
    ]
    await db.collection('agent_messages').insertMany(posts.map(([minutes, sender, text], n) => ({
      sessionId: args.directId, userId: direct.userId, messageId: 'docs-direct-' + n,
      index: direct.messageCount + n, role: 'user', parts: [{ type: 'text', text }],
      metadata: { version: 1, source: sender.type === 'agent' ? 'agent.thread' : 'nuphos', sender, sentAt: at(minutes).toISOString() },
      createdAt: at(minutes), updatedAt: at(minutes),
    })))
    const read = Object.fromEntries((direct.agentSessionIds ?? []).map((id) => ['agentReadIndex.' + id, direct.messageCount + posts.length]))
    await chats.updateOne({ sessionId: args.directId }, {
      $set: { messageCount: direct.messageCount + posts.length, transcriptUpdatedAt: at(23), lastActiveAt: at(23), updatedAt: at(23) },
      $max: read,
    })
    // The Task is shared with Ben, besides the team, which can view it.
    await chats.updateOne({ sessionId: 'docs-task-usage' }, { $set: { participantIds: [args.benId] } })
    await chats.updateOne({ sessionId: args.botId }, {
      $push: { inputRequests: { ...args.question, askedAt: at(8).toISOString(), status: 'open' } },
    })
    // Ada's own accounts, as grants that hold no token: nothing ever calls them.
    const own = { userId: args.adaId, encryptedRefreshToken: null, accessTokenExpiresAt: null, createdAt: at(600), updatedAt: at(600) }
    await db.collection('personal_credentials').insertMany([
      { ...own, provider: 'github', providerUserId: 'docs-github-ada', login: 'ada-park' },
      { ...own, provider: 'gmail', providerUserId: 'docs-google-ada', login: 'ada@example.com', teamId: args.teamId, workspaceName: args.team },
      { ...own, provider: 'google-calendar', providerUserId: 'docs-google-ada', login: 'ada@example.com', teamId: args.teamId, workspaceName: args.team },
    ])`,
    {
      ...ids,
      now: now.toISOString(),
      adaName: scene.owner.name,
      team: scene.team,
      bot: scene.bots.online,
      ...everyday,
    },
  )
  const stopBox = await seedBox(stack, token, ids.teamId, ids.adaId)

  await seedSlack(stack, token, ids.teamId, ids.botId)

  return stopBox
}

/** The team's Box, online with Claude Code until the returned function runs. */
async function seedBox(stack: ShotsStack, token: string, teamId: string, adaId: string) {
  const sandboxId = 'm_docs_studio_box'
  const stop = await connect(stack, token, scene.box, ['claude-code'])

  instaboxMachines.set(sandboxId, { id: sandboxId, state: 'running', operations: [] })
  inDb(
    stack,
    `await db.collection('agent_devices').updateOne({ deviceId: args.deviceId }, { $set: {
      box: { provider: 'instabox', sandboxId: args.sandboxId, teamId: args.teamId, createdBy: args.adaId },
      access: [{ teamId: args.teamId, everyone: true, userIds: [], managerIds: [] }],
    } })`,
    { deviceId: scene.box.deviceId, sandboxId, teamId, adaId },
  )

  return stop
}
