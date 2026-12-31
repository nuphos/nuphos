// #7276: Bot internal wakes and Bot sub-tasks stay silent while direct owner messages,
// Inbox answers and sub-task reminders (routed to the Bot's 1:1 chat) still push.
// Real backend, MongoDB and OpenAB; only APNs is captured. Run with: bun run e2e:bot-push
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { agentLog } from './agent-log.ts'
import { invitePushes } from './invite-push-scenarios.ts'
import { mentionPushes } from './mention-push-scenarios.ts'
import { postedKeys } from './posted-key-scenarios.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

import type { Stack } from './stack.ts'

type Alert = { title?: string; body?: string }
type Push = {
  at: number
  request: {
    collapseId?: string
    payload: { sessionId?: string; botId?: string; aps?: { alert?: Alert } }
  }
}

const capture = join(artifacts, 'pushes.jsonl')

writeFileSync(capture, '')
const alerts = (): Push[] =>
  readFileSync(capture, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Push)
    .filter(
      (entry) => entry.request.collapseId !== 'badge' && Boolean(entry.request.payload.aps?.alert),
    )
const forSession = (id: string) => alerts().filter((e) => e.request.payload.sessionId === id)

function client(apiUrl: string, token: string) {
  return async <T = unknown>(method: string, path: string, body?: object): Promise<T> => {
    const res = await fetch(apiUrl + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token && { authorization: `Bearer ${token}` }),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()

    assert(res.ok, `${method} ${path}: ${String(res.status)} ${text}`)

    return (text[0] === '{' ? JSON.parse(text) : text) as T
  }
}

async function joinTeammate(stack: Stack, ownerApi: ReturnType<typeof client>) {
  const email = `e2e-teammate-${String(Date.now())}@example.com`
  const anon = client(stack.apiUrl, '')

  await anon('POST', '/auth/email/request-code', { email })
  await until('teammate sign-in code', async () => Boolean(stack.signInCode(email)))
  const { token } = await anon<{ token: string }>('POST', '/auth/email/verify-code', {
    email,
    code: stack.signInCode(email),
  })
  const teammateApi = client(stack.apiUrl, token)
  const { invitation } = await ownerApi<{ invitation: { id: string } }>(
    'POST',
    `/teams/${stack.teamId}/invitations`,
    { inviteeEmail: email },
  )

  await teammateApi('POST', `/invitations/${invitation.id}/accept`)

  return { id: (await teammateApi<{ id: string }>('GET', '/auth/me')).id, api: teammateApi }
}

try {
  const stack = await startStack({
    redis: true,
    backendStub: {
      preload: resolve(import.meta.dirname, 'computer-push-sender.ts'),
      env: { E2E_PUSH_CAPTURE: capture },
    },
  })
  const api = client(stack.apiUrl, stack.token)
  const ownerId = (await api<{ id: string }>('GET', '/auth/me')).id
  const { MongoClient, ObjectId } = (await import(
    resolve(import.meta.dirname, '../../apps/backend/node_modules/mongodb')
  )) as typeof import('mongodb')
  const mongo = await new MongoClient(stack.mongoUri).connect()
  const db = mongo.db('nuphos_e2e')
  const conv = db.collection('agent_conversations')
  const finish = (label: string, marker: string) =>
    until(label, async () =>
      agentLog(stack).some((e) => e.event === 'finish' && e.marker === marker),
    )
  const teamId = stack.teamId
  const bot = (title: string, avatar: string) =>
    api<{ sessionId: string }>('POST', '/agent/bots', { teamId, title, avatar })
  const chat = (as: ReturnType<typeof client>, id: string, text: string, mentions?: string[]) =>
    as('POST', '/agent/chat', {
      teamId,
      id,
      messages: [
        {
          id: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text }],
          ...(mentions ? { metadata: { mentions } } : {}),
        },
      ],
    })
  // Setup before registering a push device so setup turns spend no rate-limit or cooldown window.
  const directBot = await bot('E2E Direct Bot', '02-leonardo')
  const decisionBot = await bot('E2E Decision Bot', '03-mona-lisa')
  const parentBot = await bot('E2E Parent Bot', '04-venus')
  const botChat = await api<{ sessionId: string }>('POST', '/agent/channels', { teamId })

  await api('POST', `/agent/conversations/${botChat.sessionId}/agents`, {
    teamId,
    sessionId: parentBot.sessionId,
  })

  const ask = JSON.stringify({
    label: 'Ask',
    category: 'preference',
    question: 'Approve?',
    body: 'Choose one.',
    options: ['Approve E2E_DELIVERY:bot-decision-answered', 'Skip'],
  })

  await chat(
    api,
    decisionBot.sessionId,
    `Ask E2E_CALL request_user_decision ${ask} E2E_DELIVERY:bot-decision-ask`,
  )
  let requestId = ''

  await until('the decision card to open', async () => {
    const doc = await conv.findOne({ sessionId: decisionBot.sessionId })

    requestId =
      (doc?.inputRequests as { id: string; status: string }[] | undefined)?.find(
        (r) => r.status === 'open',
      )?.id ?? ''

    return Boolean(requestId)
  })
  await finish('decisionBot ask turn', 'E2E_DELIVERY:bot-decision-ask')

  const teammate = await joinTeammate(stack, api)
  const nudgeTaskId = randomUUID()

  await chat(api, nudgeTaskId, 'Seed E2E_DELIVERY:nudge-seed')
  await finish('nudgeTask seed turn', 'E2E_DELIVERY:nudge-seed')
  await api('POST', `/agent/conversations/${nudgeTaskId}/participants`, {
    teamId,
    userIds: [teammate.id],
    grantComputerUse: true,
  })
  await api('PUT', `/agent/conversations/${nudgeTaskId}/parent`, {
    teamId,
    parentSessionId: parentBot.sessionId,
  })
  // Register the owner's push device now: every check below starts with a clean push state.
  await api('PUT', '/push/devices', {
    token: 'ab'.repeat(32),
    deviceId: 'e2e-phone',
    platform: 'ios',
    environment: 'sandbox',
  })
  // 1. Direct owner message -> push.
  await chat(api, directBot.sessionId, 'Hello directly E2E_DELIVERY:bot-direct')
  await finish('directBot turn', 'E2E_DELIVERY:bot-direct')
  await until('directBot push', async () => forSession(directBot.sessionId).length > 0)
  // 2. Inbox decision answer -> push.
  await api(
    'POST',
    `/agent/conversations/${decisionBot.sessionId}/decisions/${requestId}/answer?teamId=${stack.teamId}`,
    {
      choices: ['Approve E2E_DELIVERY:bot-decision-answered'],
      answeredIn: 'inbox',
    },
  )
  await finish('decisionBot answer turn', 'E2E_DELIVERY:bot-decision-answered')
  await until('decisionBot push', async () => forSession(decisionBot.sessionId).length > 0)
  // 3. Bot woken by sub-task report -> silent.
  await api('POST', `/agent/conversations/${botChat.sessionId}/channel-messages`, {
    teamId,
    text: 'Hand off E2E_REPORT_BACK E2E_DELIVERY:bot-handoff',
  })
  await finish('parentBot handoff turn', 'E2E_DELIVERY:bot-handoff')
  await until('botChat reply push', async () => forSession(botChat.sessionId).length > 0)
  const botChatReplyAt = forSession(botChat.sessionId)[0]!.at
  const parentAcpId = agentLog(stack).find(
    (e) => e.marker === 'E2E_DELIVERY:bot-handoff',
  )!.sessionId
  let subTaskId = ''

  await until('delegated sub-task to report back', async () => {
    const child = await conv.findOne({
      parentSessionId: parentBot.sessionId,
      sessionId: { $ne: nudgeTaskId },
    })

    subTaskId = (child?.sessionId as string | undefined) ?? ''

    return Boolean(
      subTaskId &&
      (await db
        .collection('agent_task_reports')
        .findOne({ sessionId: subTaskId, deliveredAt: { $exists: true } })),
    )
  })
  await until(
    'parentBot report-woken turn',
    async () =>
      agentLog(stack).filter((e) => e.event === 'finish' && e.sessionId === parentAcpId).length >=
      2,
  )
  await Bun.sleep(3_000)
  // 4. Sub-task @mention nudge -> silent.
  await chat(
    teammate.api,
    nudgeTaskId,
    `@${stack.email} check sub-task E2E_DELIVERY:subtask-nudge`,
    [ownerId],
  )
  await until('nudgeTask mention recorded', async () =>
    Boolean(
      (
        (await conv.findOne({ sessionId: nudgeTaskId }))?.mentions as
          Record<string, unknown> | undefined
      )?.[ownerId],
    ),
  )
  await finish('nudgeTask turn', 'E2E_DELIVERY:subtask-nudge')
  await Bun.sleep(3_000)
  // 5. Sub-task reminder -> Bot 1:1 chat push.
  const reminderText = 'Stand up for E2E Bot sub-task'
  const { id: reminderId } = await api<{ id: string }>('POST', '/agent/reminders', {
    sessionId: subTaskId,
    text: reminderText,
    dueAt: new Date(Date.now() + 60_000).toISOString(),
  })

  await Bun.sleep(Math.max(0, 21_000 - (Date.now() - botChatReplyAt)))
  const past = new Date(Date.now() - 1_000)

  await db
    .collection('agent_reminders')
    .updateOne({ _id: new ObjectId(reminderId) }, { $set: { dueAt: past, nextAttemptAt: past } })
  await until(
    'sub-task reminder delivered',
    async () =>
      (await api<{ status: string }>('GET', `/agent/reminders/${reminderId}`)).status ===
      'delivered',
    40_000,
  )
  await until('sub-task reminder push via botChat', async () =>
    forSession(botChat.sessionId).some((e) => e.request.payload.aps?.alert?.title === 'Reminder'),
  )

  const watchers = (await conv.findOne({ sessionId: parentBot.sessionId }))?.watcherIds as
    string[] | undefined
  const reminderPushes = forSession(botChat.sessionId).filter(
    (e) => e.request.payload.aps?.alert?.title === 'Reminder',
  )
  const evidence = {
    parentWatchedByOwner: Boolean(watchers?.includes(ownerId)),
    directBotIds: forSession(directBot.sessionId).map((e) => e.request.payload.botId),
    decisionBotIds: forSession(decisionBot.sessionId).map((e) => e.request.payload.botId),
    parentBotReportWakePushes: forSession(parentBot.sessionId).length,
    subTaskPushes: forSession(subTaskId).length,
    nudgeTaskPushes: forSession(nudgeTaskId).length,
    reminderBodies: reminderPushes.map((e) => e.request.payload.aps?.alert?.body),
  }

  writeFileSync(join(artifacts, 'bot-push.json'), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence, null, 2))
  assert.deepEqual(evidence, {
    parentWatchedByOwner: true,
    directBotIds: [directBot.sessionId],
    decisionBotIds: [decisionBot.sessionId],
    parentBotReportWakePushes: 0,
    subTaskPushes: 0,
    nudgeTaskPushes: 0,
    reminderBodies: [reminderText],
  })
  for (const check of [postedKeys, mentionPushes, invitePushes])
    await check({ teamId, ownerId, botId: directBot.sessionId, api, teammate, forSession })
  await mongo.close()
  console.log('PASS')
} finally {
  await stopAll()
}
