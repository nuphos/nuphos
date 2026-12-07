// Real backend for Android's SettingsCardLiveDeviceTest (#5953): a Bot whose chat has two real
// `update_self` turns (name, face and instructions; then a call that changes nothing). Writes
// `$E2E_ARTIFACTS/settings.json` (the test's arguments; reach the port with `adb reverse`) and keeps
// the stack up until `$E2E_ARTIFACTS/done` exists.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { agentEvents } from './agent-log.ts'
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
await fetch(`${stack.apiUrl}/auth/ai-consent`, {
  method: 'PUT',
  headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ version: '2026-11-23', accepted: true }),
})
const bot = await api('POST', '/agent/bots', { title: 'Helper', avatar: '07-ada' })
const botId = String(bot.sessionId)
const { sessionId } = await api('POST', '/agent/channels', { title: '', group: false })
const chat = String(sessionId)

await api('POST', `/agent/conversations/${chat}/agents`, { sessionId: botId })
const call = (args: object) =>
  `E2E_SHOWN E2E_CALL update_self ${JSON.stringify({ label: 'Update my settings', ...args })}`
const turns: [string, object][] = [
  ['first', { avatar: '05-rembrandt', instructions: 'Be brief.\nWatch CI.\nReply in English.' }],
  [
    'second',
    {
      name: 'Release Helper',
      avatar: '03-mona-lisa',
      instructions: 'Be brief.\nWatch CI and releases.\nReply in English.',
    },
  ],
  // The same values again: nothing changes, so it stays a tool row.
  ['third', { name: 'Release Helper' }],
]

for (const [marker, args] of turns) {
  await api('POST', `/agent/conversations/${chat}/channel-messages`, {
    text: `Update yourself ${call(args)} E2E_DELIVERY:${marker}`,
  })
  await until(`the ${marker} turn`, async () =>
    agentEvents(stack).includes(`finish E2E_DELIVERY:${marker}`),
  )
}
const me = (await api('GET', '/auth/me')) as { user?: { id: string }; id?: string }

writeFileSync(
  join(artifacts, 'settings.json'),
  JSON.stringify({
    port: new URL(stack.apiUrl).port,
    token: stack.token,
    userId: me.user?.id ?? me.id ?? '',
    teamId: stack.teamId,
    botId,
    botChat: chat,
  }),
)
console.log(`ready: ${join(artifacts, 'settings.json')}`)
await until('the device test to finish', async () => existsSync(join(artifacts, 'done')), 3_600_000)
stopAll()
process.exit(0)
