// #9029: a Bot sends a report to a group chat as an artifact, and a member opens it there.
import { botNamed } from './bot-access-db.ts'
import { artifacts, until } from './processes.ts'

import type { Scenario } from './ui.ts'

const report = {
  label: 'Show the report',
  artifactId: 'latency-report',
  title: 'Latency report',
  kind: 'html',
  content:
    '<!doctype html><body style="font-family:sans-serif;margin:32px"><h1>Checkout latency</h1><p>p95 fell from 480 ms to 210 ms (fixture data).</p><table border="1" cellpadding="8"><tr><th>Week</th><th>p95</th></tr><tr><td>1</td><td>480 ms</td></tr><tr><td>2</td><td>210 ms</td></tr></table></body>',
}

export const chatArtifactScenarios: Scenario[] = [
  {
    name: 'a report a Bot posts to a group chat opens there as an HTML artifact',
    run: async (page, stack, desktop) => {
      if (!desktop) throw new Error('Desktop handle is required to open the chat')
      const bot = botNamed(stack, 'E2E Bot')

      if (!bot) throw new Error('The E2E Bot is not stored yet')
      const api = async <T>(path: string, body: object): Promise<T> => {
        const response = await fetch(`${stack.apiUrl}${path}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${stack.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ teamId: stack.teamId, ...body }),
        })
        const text = await response.text()

        if (!response.ok) throw new Error(`${path} answered ${String(response.status)}: ${text}`)

        return (path === '/agent/chat' ? undefined : JSON.parse(text)) as T
      }
      const { sessionId: chatId } = await api<{ sessionId: string }>('/agent/channels', {
        title: 'E2E reports',
      })

      await api(`/agent/conversations/${chatId}/agents`, { sessionId: bot.sessionId })
      // E2E_SHOWN stores each call in the Bot's transcript, as a real runtime's are.
      const turn = (text: string) =>
        api('/agent/chat', {
          id: bot.sessionId,
          messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
        })

      await turn(`E2E_SHOWN\nE2E_CALL render_artifact ${JSON.stringify(report)}`)
      await turn(
        `E2E_SHOWN\nE2E_CALL channel_post ${JSON.stringify({
          label: 'Send the report',
          channelId: chatId,
          text: 'The latency report is ready.',
          artifacts: [{ artifactId: report.artifactId }],
        })}`,
      )

      await desktop.openDeepLink(`nuphos://open?path=/teams/${stack.teamId}/agent/${chatId}`)
      await page
        .getByRole('paragraph')
        .getByText('The latency report is ready.')
        .waitFor({ timeout: 30_000 })
      const card = page.getByRole('button', { name: /Latency report/ }).last()

      await card.waitFor()
      await page.screenshot({ path: `${artifacts}/chat-artifact-card.png` })
      await card.click()
      await until('the report to open', async () => {
        for (const frame of page.frames())
          if (await frame.getByRole('heading', { name: 'Checkout latency' }).count()) return true

        return false
      })
      await page.screenshot({ path: `${artifacts}/chat-artifact-open.png` })
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        await page.screenshot({
          path: `${artifacts}/chat-artifact-open-${scheme}.png`,
          animations: 'disabled',
        })
      }
      await page.emulateMedia({ colorScheme: null })
    },
  },
]
