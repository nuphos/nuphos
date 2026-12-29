// #8784: a new Task's id is not looked up until the server has stored it, so its first send
// does not make the backend answer 404. The app's main process makes both requests, out of
// Playwright's reach, so a second app reaches the backend through a proxy that holds the send.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { client, must } from './binding-access-scenarios.ts'
import { startDesktop } from './desktop.ts'
import { startLatencyProxy } from './latency-proxy.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

/** Long enough for a lookup, which leaves as soon as the new Task's panel has its id. */
const LOOKUP_MS = 5_000

export const unstoredChatScenarios: Scenario[] = [
  {
    name: 'a new Task is not looked up while its first send has yet to be stored',
    run: async (_page, stack) => {
      const me = (await client(stack.apiUrl, stack.token)('GET', '/auth/me')).body as { id: string }
      const proxy = await startLatencyProxy(stack.apiUrl)
      const signIn = join(artifacts, 'sign-in-held-send')

      mkdirSync(signIn, { recursive: true })
      writeFileSync(
        join(signIn, 'desktop.yaml'),
        `api: ${proxy.url}\ntoken: ${stack.token}\nuserInfo:\n  id: ${me.id}\n`,
        { mode: 0o600 },
      )
      const theirs = await startDesktop(proxy.url, { name: 'held-send' })

      try {
        await newTask(theirs.page)
        const first = proxy.hold('POST /agent/chat')

        try {
          await send(theirs.page, 'Say hello E2E_DELIVERY:unstored')
          await until('the first send to reach the proxy', async () => first.body)
          await theirs.page.waitForTimeout(LOOKUP_MS)
          const { id } = JSON.parse(first.body!) as { id: string }
          const lookups = proxy.held.filter(
            ({ method, path }) =>
              method === 'GET' && path.split('?')[0] === `/agent/conversations/${id}`,
          )

          must(
            lookups.length === 0,
            `the new Task not to be looked up before it is stored, got ${JSON.stringify(lookups)}`,
          )
        } finally {
          first.release()
        }
        await theirs.page.getByText('ACK E2E_DELIVERY:unstored').waitFor()
      } finally {
        await theirs.stop()
        proxy.close()
      }
    },
  },
]
