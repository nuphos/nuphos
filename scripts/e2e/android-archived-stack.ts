// Real backend for Android's ArchivedListLiveDeviceTest: 35 archived Tasks, more than the Archived sheet's first
// page of 30, and one Task still open. Writes `$E2E_ARTIFACTS/archived.json` (the test's arguments; reach the
// port with `adb reverse`) and keeps the stack up until `$E2E_ARTIFACTS/done` exists.
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const stack = await startStack()
const api = async (method: string, path: string, body?: object) => {
  const response = await fetch(`${stack.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify({ teamId: stack.teamId, ...body }),
  })

  if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

  return (await response.json()) as Record<string, unknown>
}

// The phone app reads AI features only after its user accepted their terms (AccountApi.AI_CONSENT_VERSION).
const consent = await fetch(`${stack.apiUrl}/auth/ai-consent`, {
  method: 'PUT',
  headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ version: '2026-11-23', accepted: true }),
})

if (!consent.ok) throw new Error(`Consent answered ${String(consent.status)}`)

/** A Task as another device leaves it: an imported local session whose one message is its brief. */
const task = async (title: string) => {
  const sessionId = randomUUID()

  await api('PUT', `/agent/conversations/${sessionId}/transcript`, {
    title,
    agentRuntime: 'claude-code',
    import: true,
    messages: [
      { id: randomUUID(), role: 'user', parts: [{ type: 'text', text: `Brief: ${title}` }] },
    ],
  })

  return sessionId
}

// Listed newest-archived first: the first title is archived last.
const titles = [
  'Migrate the billing export',
  'Rotate the staging keys',
  'Draft the release notes',
  'Compare the cache options',
  'Review the onboarding copy',
  'Trim the Docker image',
  'Check the backup schedule',
  'Audit the webhook retries',
  'Rename the metrics labels',
  'Archive the old dashboards',
  'Profile the search endpoint',
  'Split the settings module',
  'Update the privacy notice',
  'Retire the legacy importer',
  'Tune the queue timeouts',
  'Document the deploy steps',
  'Fix the flaky upload test',
  'Clean up the feature flags',
  'Translate the pricing page',
  'Measure the cold start time',
  'Plan the database upgrade',
  'Review the access policies',
  'Benchmark the image resizer',
  'Sort out the email bounces',
  'Simplify the sign-up form',
  'Prune the unused indexes',
  'Refresh the demo workspace',
  'Move the cron jobs',
  'Write the incident summary',
  'Group the support macros',
  'Patch the CSV parser',
  'Export the survey results',
  'Prepare the security review',
  'Batch the thumbnail jobs',
  'Shorten the onboarding tour',
]
const ids: string[] = []

for (const title of titles) ids.push(await task(title))

for (const sessionId of ids.toReversed()) {
  await api('PATCH', `/agent/conversations/${sessionId}/archive`, { archived: true })
  // Archive times a few milliseconds apart, so the order never rests on a tie.
  await new Promise((resolve) => setTimeout(resolve, 5))
}
// One Task left open, so the Tasks list ends with Archived below it.
await task('Plan the quarterly roadmap review')

// Read back as the phone does: 30 newest-archived first, then the rest.
type Page = { conversations: { sessionId: string }[]; hasMore?: boolean; nextCursor?: string }
const archived = async (cursor?: string) =>
  (await api(
    'GET',
    `/agent/conversations?${new URLSearchParams({
      teamId: stack.teamId,
      scope: 'mine',
      sort: 'archived',
      limit: '30',
      ...(cursor ? { cursor } : {}),
    }).toString()}`,
  )) as Page
const first = await archived()
const second = await archived(first.nextCursor)
const read = [...first.conversations, ...second.conversations].map((row) => row.sessionId)

if (first.conversations.length !== 30 || !first.hasMore || read.join() !== ids.join())
  throw new Error('The archived Tasks did not read back newest-archived first in pages of 30')
const me = (await api('GET', '/auth/me')) as { user?: { id: string }; id?: string }

writeFileSync(
  join(artifacts, 'archived.json'),
  JSON.stringify({
    port: new URL(stack.apiUrl).port,
    token: stack.token,
    userId: me.user?.id ?? me.id ?? '',
    teamId: stack.teamId,
    // Newest-archived first, comma-separated for `am instrument -e`.
    ids: ids.join(','),
  }),
)
console.log(`ready: ${join(artifacts, 'archived.json')}`)
await until('the device test to finish', async () => existsSync(join(artifacts, 'done')), 3_600_000)
await stopAll()
process.exit(0)
