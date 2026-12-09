// Real backend for Android's InboxListLiveDeviceTest: a Bot whose two Tasks each wait on a question, and a Task of
// its own that waits on one. Writes `$E2E_ARTIFACTS/inbox.json` (the test's arguments; reach the port with
// `adb reverse`) and keeps the stack up until `$E2E_ARTIFACTS/done` exists.
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { artifacts, stopAll, until } from './processes.ts'
import { inDatabase } from './shared-task-helpers.ts'
import { startStack } from './stack.ts'

const stack = await startStack()
const api = async (method: string, path: string, body?: object) => {
  const response = await fetch(`${stack.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })

  if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

  return (await response.json()) as Record<string, unknown>
}

// The phone app reads AI features only after its user accepted their terms (AccountApi.AI_CONSENT_VERSION).
await api('PUT', '/auth/ai-consent', { version: '2026-11-23', accepted: true })

const bot = (await api('POST', '/agent/bots', {
  teamId: stack.teamId,
  title: 'Release Lead',
  avatar: '05-rembrandt',
  agentRuntime: 'claude-code',
})) as { sessionId: string }

/** A Task as another device leaves it: an imported session whose one message is its brief. */
const task = async (title: string, agentRuntime: string) => {
  const sessionId = randomUUID()

  await api('PUT', `/agent/conversations/${sessionId}/transcript`, {
    teamId: stack.teamId,
    title,
    agentRuntime,
    import: true,
    messages: [
      { id: randomUUID(), role: 'user', parts: [{ type: 'text', text: `Brief: ${title}` }] },
    ],
  })

  return sessionId
}

/** What `request_user_decision` stores; written directly, as no agent runs these Tasks. */
const ask = (sessionId: string, id: string, question: string, askedAt: string, parent?: string) =>
  inDatabase(
    stack.mongoUri,
    `const [sessionId, id, question, askedAt, parent] = process.argv.slice(2)
    await db.collection('agent_conversations').updateOne({ sessionId }, {
      $set: parent ? { parentSessionId: parent } : {},
      $push: { inputRequests: { id, category: 'preference', question, options: ['Yes', 'No'],
        askedAt: new Date(askedAt), status: 'open' } },
    })`,
    sessionId,
    id,
    question,
    askedAt,
    parent ?? '',
  )

const docs = await task('Docs deploy', 'claude-code')
const notes = await task('Release notes', 'claude-code')
const certs = await task('Rotate staging certificates', 'codex')

ask(
  docs,
  'q-region',
  'Which region should the docs site deploy to?',
  '2026-11-17T09:00:00Z',
  bot.sessionId,
)
ask(notes, 'q-notes', 'Publish the 4.2 release notes now?', '2026-11-17T09:02:00Z', bot.sessionId)
// Asked last, so its group leads.
ask(certs, 'q-cert', 'Rotate the staging certificate tonight?', '2026-11-17T09:05:00Z')

// Read back as the phone does: every waiting question, under the Bot or Task that asked.
type Listed = { conversations: { sessionId: string; inputRequests?: { id: string }[] }[] }
const listed = (await api(
  'GET',
  `/agent/conversations?${new URLSearchParams({ teamId: stack.teamId, pendingDecision: 'true', limit: '100' }).toString()}`,
)) as Listed
const open = listed.conversations.flatMap((row) =>
  (row.inputRequests ?? []).map((request) => request.id),
)

if (open.toSorted().join() !== 'q-cert,q-notes,q-region')
  throw new Error(`The open questions read back as ${open.join(', ')}`)
const me = (await api('GET', '/auth/me')) as { user?: { id: string }; id?: string }

writeFileSync(
  join(artifacts, 'inbox.json'),
  JSON.stringify({
    port: new URL(stack.apiUrl).port,
    token: stack.token,
    userId: me.user?.id ?? me.id ?? '',
    teamId: stack.teamId,
    botId: bot.sessionId,
  }),
)
console.log(`ready: ${join(artifacts, 'inbox.json')}`)
await until('the device test to finish', async () => existsSync(join(artifacts, 'done')), 3_600_000)
await stopAll()
process.exit(0)
