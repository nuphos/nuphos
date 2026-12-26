// #4936: a Slack channel's hidden record pushes to no phone, counts as no unread,
// lists nowhere and opens for no one, even after a restart. Real backend, MongoDB and OpenAB; Slack and APNs
// are stubbed. Run with: bun scripts/e2e/run-slack-silent.ts
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { artifacts, stopAll, until } from './processes.ts'
import { addSlackUser, sealSlackToken, sendSlackEvent, slackPosts } from './slack-stub.ts'
import { startStack } from './stack.ts'

const WORKSPACE = 'TE2E'
const CHANNEL = 'CE2E'
const capture = join(artifacts, 'pushes.jsonl')

writeFileSync(capture, '')
const pushes = () =>
  readFileSync(capture, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { request: { payload: Record<string, unknown> } })

try {
  const stack = await startStack({
    backendStub: {
      preload: resolve(import.meta.dirname, 'computer-push-sender.ts'),
      env: { E2E_PUSH_CAPTURE: capture },
    },
  })
  const api = async <T = unknown>(method: string, path: string, body?: object): Promise<T> => {
    const response = await fetch(stack.apiUrl + path, {
      method,
      headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify({ teamId: stack.teamId, ...body }) } : {}),
    })

    assert(response.ok, `${method} ${path}: ${response.status} ${await response.clone().text()}`)

    const text = await response.text()

    // A turn answers as an event stream.
    return (text[0] === '{' ? JSON.parse(text) : text) as T
  }
  const { MongoClient, ObjectId } = await import(
    resolve(import.meta.dirname, '../../apps/backend/node_modules/mongodb/lib/index.js')
  )
  const client = await new MongoClient(stack.mongoUri).connect()
  const db = client.db('nuphos_e2e')

  addSlackUser('UE2EBOT', { team_id: WORKSPACE, email: 'bot@example.com', name: 'E2E App' })
  addSlackUser('UOWNER', { team_id: WORKSPACE, email: stack.email, name: 'Owner in Slack' })
  await db.collection('team_byos_bindings').updateOne(
    { _id: new ObjectId(stack.teamId) },
    {
      $push: {
        slackWorkspaces: {
          id: new ObjectId(),
          slackTeamId: WORKSPACE,
          slackTeamName: 'E2E',
          botUserId: 'UE2EBOT',
          encryptedBotToken: sealSlackToken('xoxb-e2e'),
          installerSlackUserId: null,
          scope: '',
          createdAt: new Date(),
        },
      },
    },
    { upsert: true },
  )
  const bot = await api<{ sessionId: string }>('POST', '/agent/bots', {
    title: 'E2E Bot',
    avatar: '02-leonardo',
  })
  const { mapping } = await api<{ mapping: { externalChatId: string } }>('PUT', '/slack/mappings', {
    slackWorkspaceId: WORKSPACE,
    slackChannelId: CHANNEL,
  })
  const chatId: string = mapping.externalChatId

  await api('POST', `/slack/mappings/${WORKSPACE}/${CHANNEL}/bots`, { botSessionId: bot.sessionId })
  await api('PUT', '/push/devices', {
    token: 'ab'.repeat(32),
    deviceId: 'e2e-phone',
    platform: 'ios',
    environment: 'sandbox',
  })
  // As the startup backfill before #4936 left it: the connecting admin watching it.
  const me = (await api<{ id: string }>('GET', '/auth/me')).id

  await db
    .collection('agent_conversations')
    .updateOne({ sessionId: chatId }, { $set: { watcherIds: [me] } })
  // A deploy restarts the backend, which runs its startup migrations on every record.
  await stack.restartBackend()
  const record = await db.collection('agent_conversations').findOne({ sessionId: chatId })
  const before = pushes().length
  let events = 0
  const slack = async (text: string) => {
    events += 1
    await sendSlackEvent(stack, {
      type: 'event_callback',
      team_id: WORKSPACE,
      event_id: `EvSilent${String(events)}`,
      event: {
        type: 'message',
        channel: CHANNEL,
        user: 'UOWNER',
        ts: `${String(1_800_000_000 + events)}.000100`,
        text,
      },
    })
    await until(`the Bot to answer "${text}"`, async () =>
      Boolean(
        await db.collection('agent_messages').findOne({
          sessionId: chatId,
          'metadata.sender.type': 'agent',
          'parts.text': { $regex: text.split(' ').at(-1) },
        }),
      ),
    )
  }

  await slack('Status update E2E_DELIVERY:slack-silent')
  // The answer's nudge goes out right after the post; give it time to arrive.
  await new Promise((done) => setTimeout(done, 3000))
  const chatPushes = pushes()
    .slice(before)
    .filter((push) => JSON.stringify(push).includes(chatId))
  const unread = await api<{ count: number }>('GET', `/agent/unread-count?teamId=${stack.teamId}`)
  const listed = await api<{ conversations: { sessionId: string }[] }>(
    'GET',
    `/agent/conversations?teamId=${stack.teamId}&scope=team&kind=channel`,
  )
  // What an old push or a deep link opens.
  const opened = await fetch(
    `${stack.apiUrl}/agent/conversations/${chatId}?teamId=${stack.teamId}`,
    {
      headers: { authorization: `Bearer ${stack.token}` },
    },
  )
  const evidence = {
    chatId,
    owner: record?.userId,
    watcherIdsAfterRestart: record?.watcherIds ?? null,
    chatPushes,
    unread,
    listed: listed.conversations.some((row) => row.sessionId === chatId),
    openedStatus: opened.status,
  }

  writeFileSync(join(artifacts, 'slack-silent.json'), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence, null, 2))
  assert.deepEqual(chatPushes, [], 'the Slack channel pushed to a phone')
  assert.equal(evidence.watcherIdsAfterRestart, null, 'someone still watches the hidden record')
  assert.equal(unread.count, 0, 'the hidden record counts as unread')
  assert.equal(evidence.listed, false, 'the hidden record is listed')
  assert.equal(opened.status, 404, 'an old push or deep link still opens the hidden record')

  // A key the Bot quotes in a post is redacted in Slack, as it is in the record.
  const key = `ghp_${'e2eFakeSlak0'.repeat(3)}`
  const call = { label: 'Post', channelId: chatId, text: `rotated: ${key} done` }
  const text = `E2E_CALL channel_post ${JSON.stringify(call)} E2E_DELIVERY:slack-key`

  await api('POST', '/agent/chat', {
    id: bot.sessionId,
    messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
  })
  const posted = () => slackPosts().filter((post) => JSON.stringify(post).includes('rotated:'))

  await until('the post in Slack', async () => posted().length > 0)
  console.log(JSON.stringify(posted()))
  assert(!JSON.stringify(posted()).includes(key), 'the key is in the Slack post')
  assert(JSON.stringify(posted()).includes('REDACTED:github-token'), 'the Slack post has no marker')
  await client.close()
  console.log('PASS')
} finally {
  await stopAll()
}
