// The Bot-access scenarios' reads and writes of the E2E database, where no route serves them.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import type { Stack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')

/** Runs a script against the E2E database; it prints one JSON line. */
function mongo(stack: Stack, script: string, ...args: string[]): unknown {
  const out = execFileSync('bun', ['-e', script, stack.mongoUri, ...args], {
    cwd: BACKEND_DIR,
    timeout: 10_000,
  }).toString()

  return out.trim() ? JSON.parse(out) : null
}

type StoredAccess = {
  awsRoleIds?: string[]
  deviceIds?: string[]
  resendIntegrationIds?: string[]
  allCredentials?: boolean
  allDevices?: boolean
} | null

/** A Bot's stored credentialAccess, by its name; null until there is one. */
export function botNamed(stack: Stack, title: string) {
  return mongo(
    stack,
    `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const bots = client.db('nuphos_e2e').collection('agent_conversations')
    const bot = await bots.findOne({ title: process.argv[2], avatar: { $exists: true } })
    console.log(bot ? JSON.stringify({ sessionId: bot.sessionId, access: bot.credentialAccess ?? null }) : '')
    await client.close()`,
    title,
  ) as { sessionId: string; access: StoredAccess } | null
}

/** Updates a Bot's record where no route does what a scenario needs. */
export function updateBot(stack: Stack, sessionId: string, update: object) {
  mongo(
    stack,
    `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const bots = client.db('nuphos_e2e').collection('agent_conversations')
    await bots.updateOne({ sessionId: process.argv[2] }, JSON.parse(process.argv[3]))
    await client.close()`,
    sessionId,
    JSON.stringify(update),
  )
}

/** Links `resource` to a conversation as a bind stores it, or removes its links when null. */
export function linkResource(stack: Stack, sessionId: string, resource: object | null) {
  mongo(
    stack,
    `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const db = client.db('nuphos_e2e')
    const links = db.collection('agent_resource_links')
    const resource = JSON.parse(process.argv[3])
    const chat = await db.collection('agent_conversations').findOne({ sessionId: process.argv[2] })
    if (resource) await links.insertOne({ conversationId: chat._id, sessionId: chat.sessionId, teamId: chat.teamId, resource })
    else await links.deleteMany({ conversationId: chat._id })
    await client.close()`,
    sessionId,
    JSON.stringify(resource),
  )
}

/** A conversation record as stored, by its session id; null when there is none. */
export function conversationOf(stack: Stack, sessionId: string) {
  return mongo(
    stack,
    `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const chat = await client.db('nuphos_e2e').collection('agent_conversations').findOne({ sessionId: process.argv[2] })
    console.log(chat ? JSON.stringify({ userId: chat.userId, teamId: chat.teamId }) : '')
    await client.close()`,
    sessionId,
  ) as { userId: string; teamId: string } | null
}

/** Stores a conversation, or removes it when `chat` is null; no route opens a chat between two Bots. */
export function storeConversation(stack: Stack, sessionId: string, chat: object | null) {
  mongo(
    stack,
    `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const chats = client.db('nuphos_e2e').collection('agent_conversations')
    const chat = JSON.parse(process.argv[3])
    if (chat) await chats.insertOne({ sessionId: process.argv[2], createdAt: new Date(), updatedAt: new Date(), lastActiveAt: new Date(), ...chat })
    else await chats.deleteOne({ sessionId: process.argv[2] })
    await client.close()`,
    sessionId,
    JSON.stringify(chat),
  )
}

/** Stores messages for a conversation, or removes its messages when `messages` is null. */
export function storeMessages(stack: Stack, sessionId: string, messages: object[] | null) {
  mongo(
    stack,
    `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const col = client.db('nuphos_e2e').collection('agent_messages')
    const items = JSON.parse(process.argv[3])
    if (items) await col.insertMany(items.map((item: Record<string, unknown>) => ({ sessionId: process.argv[2], createdAt: new Date(), ...item })))
    else await col.deleteMany({ sessionId: process.argv[2] })
    await client.close()`,
    sessionId,
    JSON.stringify(messages),
  )
}

/** Gives the team's custom MCP server a name no route would, as if saved before a rule. */
export function renameMcpServer(stack: Stack, name: string) {
  mongo(
    stack,
    `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const servers = client.db('nuphos_e2e').collection('team_mcp_servers')
    await servers.updateOne({ teamId: process.argv[2] }, { $set: { name: process.argv[3] } })
    await client.close()`,
    stack.teamId,
    name,
  )
}
