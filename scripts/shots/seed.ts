// The made-up team every shot shows. Only example.com addresses and invented names: a shot
// must never carry a real account.
import { until } from '../e2e/processes.ts'

import { call, connect, inDb, runtimeFor, runtimesOf, signIn } from './api.ts'
import { seedEveryday } from './seed-everyday.ts'

import type { ShotsStack } from './stack.ts'

export const scene = {
  team: 'Acme Studio',
  owner: { email: 'ada@example.com', name: 'Ada Park', username: 'ada' },
  members: [
    { email: 'ben@example.com', name: 'Ben Ortiz', username: 'ben', role: 'EDITOR' },
    { email: 'chen@example.com', name: 'Chen Wei', username: 'chen', role: 'VIEWER' },
  ],
  // Ada's computers: the one Nuphos runs on, a server that stays online and a laptop that
  // goes offline once its Bot is made. The ids only keep a run's order the same.
  thisComputer: "Ada's workstation",
  server: { deviceId: 'docs-studio-server', label: 'Studio server', platform: 'linux' },
  laptop: { deviceId: 'docs-ada-macbook', label: "Ada's MacBook", platform: 'darwin' },
  // A cloud computer Nuphos runs on instabox for the team.
  box: { deviceId: 'docs-studio-box', label: 'Studio Box', platform: 'linux' },
  bots: { online: 'Docs helper', offline: 'Laptop helper' },
  channel: 'website-redesign',
  task: 'Refresh the pricing page copy',
} as const

export type Seeded = { teamId: string; ownerToken: string; stop: () => void }

/** Names the computer this Nuphos registered for the owner once it shows up, instead of the
 *  machine's host name. Registration never overwrites a name chosen this way. */
export async function nameThisComputer(stack: ShotsStack, token: string) {
  const known = new Set<string>([scene.server.deviceId, scene.laptop.deviceId, scene.box.deviceId])
  let deviceId = ''

  await until('this computer to register', async () => {
    const { devices } = await call<{ devices: { deviceId: string }[] }>(
      stack,
      'GET',
      '/agent/devices',
      token,
    )

    deviceId = devices.find((device) => !known.has(device.deviceId))?.deviceId ?? ''

    return deviceId
  })
  await call(stack, 'PATCH', `/agent/devices/${deviceId}`, token, { label: scene.thisComputer })
}

export async function seed(stack: ShotsStack, now: Date): Promise<Seeded> {
  const ownerToken = await signIn(stack, scene.owner)
  const { team } = await call<{ team: { id: string } }>(stack, 'POST', '/teams', ownerToken, {
    name: scene.team,
  })
  const teamId = team.id
  const memberIds: string[] = []

  for (const member of scene.members) {
    const token = await signIn(stack, member)
    const { invitation } = await call<{ invitation: { id: string } }>(
      stack,
      'POST',
      `/teams/${teamId}/invitations`,
      ownerToken,
      { inviteeEmail: member.email, role: member.role },
    )

    await call(stack, 'POST', `/invitations/${invitation.id}/accept`, token)
    memberIds.push((await call<{ id: string }>(stack, 'GET', '/auth/me', token)).id)
  }
  const ownerId = (await call<{ id: string }>(stack, 'GET', '/auth/me', ownerToken)).id
  const agent = <T>(method: string, path: string, body?: object) =>
    call<T>(stack, method, path, ownerToken, body && { teamId, ...body })

  const stopServer = await connect(stack, ownerToken, scene.server, ['claude-code', 'codex'])
  const stopLaptop = await connect(stack, ownerToken, scene.laptop, ['claude-code'])
  const server = await runtimesOf(stack, ownerToken, teamId, scene.server.deviceId)
  const serverClaude = runtimeFor(server, /^Claude Code/)
  const serverCodex = runtimeFor(server, /^Codex/)
  const laptopClaude = runtimeFor(
    await runtimesOf(stack, ownerToken, teamId, scene.laptop.deviceId),
    /^Claude Code/,
  )
  const online = await agent<{ sessionId: string }>('POST', '/agent/bots', {
    title: scene.bots.online,
    avatar: '02-leonardo',
    runtimeId: serverClaude.id,
  })
  const offline = await agent<{ sessionId: string }>('POST', '/agent/bots', {
    title: scene.bots.offline,
    avatar: '07-ada',
    runtimeId: laptopClaude.id,
  })

  // The Bots list shows a Bot once the owner has a chat with it.
  const directIds: string[] = []

  for (const bot of [online, offline]) {
    const { sessionId } = await agent<{ sessionId: string }>('POST', '/agent/channels', {
      title: '',
      group: false,
    })

    await agent('POST', `/agent/conversations/${sessionId}/agents`, { sessionId: bot.sessionId })
    directIds.push(sessionId)
  }

  // The project's group chat: the team, the online Bot, and a morning of posts. The offline Bot
  // stays out of it, so the chat shows no notice about a Bot that cannot reply.
  const { sessionId: channelId } = await agent<{ sessionId: string }>('POST', '/agent/channels', {
    title: scene.channel,
    group: true,
  })

  await agent('POST', `/agent/conversations/${channelId}/participants?teamId=${teamId}`, {
    userIds: memberIds,
    grantComputerUse: true,
  })
  await agent('POST', `/agent/conversations/${channelId}/agents`, { sessionId: online.sessionId })
  const [ben] = scene.members

  inDb(
    stack,
    `
    const at = (minutes) => new Date(Date.parse(args.now) - minutes * 60_000)
    const channel = await db.collection('agent_conversations').findOne({ sessionId: args.channelId })
    const posts = [
      [42, { type: 'user', id: args.benId, displayName: args.benName }, 'Kicking off the redesign. Goal for this week: a new pricing page and a cleaner header.'],
      [36, { type: 'user', id: args.adaId, displayName: args.adaName }, '@' + args.bot + ' can you list what the current pricing page says, section by section?'],
      [35, { type: 'agent', id: args.botId, displayName: args.bot }, 'Sure. It has four sections: the plan table, a feature comparison, an FAQ and a contact form. I will post a short outline of each here.'],
    ]
    await db.collection('agent_messages').insertMany(posts.map(([minutes, sender, text], n) => ({
      sessionId: args.channelId, userId: channel.userId, messageId: 'docs-post-' + n,
      index: channel.messageCount + n, role: 'user', parts: [{ type: 'text', text }],
      metadata: { version: 1, source: sender.type === 'agent' ? 'agent.thread' : 'nuphos', sender, sentAt: at(minutes).toISOString() },
      createdAt: at(minutes), updatedAt: at(minutes),
    })))
    const read = Object.fromEntries((channel.agentSessionIds ?? []).map((id) => ['agentReadIndex.' + id, channel.messageCount + posts.length]))
    await db.collection('agent_conversations').updateOne({ sessionId: args.channelId }, {
      $set: { messageCount: channel.messageCount + posts.length, transcriptUpdatedAt: at(35), lastActiveAt: at(35) },
      $max: read,
    })`,
    {
      now: now.toISOString(),
      channelId,
      benId: memberIds[0],
      benName: ben.name,
      adaId: ownerId,
      adaName: scene.owner.name,
      bot: scene.bots.online,
      botId: online.sessionId,
    },
  )

  // The laptop goes to sleep: its Bot reads as offline in its direct chat.
  stopLaptop()
  await until(`${scene.bots.offline} to read as offline`, async () => {
    const { agents } = await call<{
      agents: { sessionId?: string; presence?: { reason?: string } }[]
    }>(stack, 'GET', `/agent/conversations/${directIds[1]}/agents?teamId=${teamId}`, ownerToken)

    return agents.some((row) => row.presence?.reason === 'computer_offline')
  })
  // It went to sleep two hours ago, not just now.
  inDb(
    stack,
    `await db.collection('agent_devices').updateOne({ deviceId: args.deviceId },
      { $set: { lastSeenAt: new Date(Date.parse(args.now) - 2 * 3600_000) } })`,
    { now: now.toISOString(), deviceId: scene.laptop.deviceId },
  )

  // Codex on the server falls back to Claude Code there; Claude Code has no fallback yet.
  await call(stack, 'PUT', `/teams/${teamId}/runtime-fallbacks/${serverCodex.id}`, ownerToken, {
    fallbackRuntimeId: serverClaude.id,
  })

  // A Task whose turn Claude Code could not run, out of usage.
  inDb(
    stack,
    `
    const at = (minutes) => new Date(Date.parse(args.now) - minutes * 60_000)
    const sessionId = 'docs-task-usage'
    await db.collection('agent_conversations').insertOne({
      sessionId, teamId: args.teamId, userId: args.adaId, runtimeId: args.runtimeId,
      runtimeLabel: 'Claude Code', title: args.title, messageCount: 2,
      createdAt: at(12), updatedAt: at(11), lastActiveAt: at(11), transcriptUpdatedAt: at(11),
    })
    await db.collection('agent_messages').insertMany([
      { sessionId, userId: args.adaId, messageId: 'docs-task-ask', index: 0, role: 'user',
        parts: [{ type: 'text', text: 'Rewrite the pricing page intro in two short sentences.' }],
        createdAt: at(12), updatedAt: at(12) },
      { sessionId, userId: args.adaId, messageId: 'docs-task-failed', index: 1, role: 'assistant',
        parts: [{ type: 'turn-interrupted', id: 'docs-task-failed', reason: 'error', cause: 'usage_limit',
          message: 'You’ve hit your usage limit.', createdAt: at(11).toISOString() }],
        createdAt: at(11), updatedAt: at(11) },
    ])`,
    {
      now: now.toISOString(),
      teamId,
      adaId: ownerId,
      runtimeId: serverClaude.id,
      title: scene.task,
    },
  )

  const ids = { teamId, adaId: ownerId, benId: memberIds[0] ?? '', botId: online.sessionId }
  const stopBox = await seedEveryday(stack, now, ownerToken, { ...ids, directId: directIds[0] })

  return {
    teamId,
    ownerToken,
    stop: () => {
      stopServer()
      stopBox()
    },
  }
}
