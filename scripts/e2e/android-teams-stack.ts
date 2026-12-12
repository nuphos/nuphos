// Real backend for Android's TeamSwitcherLiveDeviceTest: a user in three teams, the stack's own renamed and two
// more. Writes `$E2E_ARTIFACTS/teams.json` (the test's arguments; reach the port with `adb reverse`) and keeps the
// stack up until `$E2E_ARTIFACTS/done` exists.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { artifacts, stopAll, until } from './processes.ts'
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
// The names TeamSwitcherLiveDeviceTest expects, in the order the user joined them.
const names = ['Northwind Labs', 'Fixture Beta', 'Design Studio']

await api('PATCH', `/teams/${stack.teamId}`, { name: names[0] })
for (const name of names.slice(1)) await api('POST', '/teams', { name })

// Read back as the phone does.
const { teams } = (await api('GET', '/teams')) as { teams: { id: string; name: string }[] }

if (teams.map((team) => team.name).join() !== names.join() || teams[0]?.id !== stack.teamId)
  throw new Error(`The teams read back as ${teams.map((team) => team.name).join(', ')}`)
const me = (await api('GET', '/auth/me')) as { user?: { id: string }; id?: string }

writeFileSync(
  join(artifacts, 'teams.json'),
  JSON.stringify({
    port: new URL(stack.apiUrl).port,
    token: stack.token,
    userId: me.user?.id ?? me.id ?? '',
    // In the order of `names`, comma-separated for `am instrument -e`; the first is the one the app opens on.
    teamIds: teams.map((team) => team.id).join(','),
  }),
)
console.log(`ready: ${join(artifacts, 'teams.json')}`)
await until('the device test to finish', async () => existsSync(join(artifacts, 'done')), 3_600_000)
await stopAll()
process.exit(0)
