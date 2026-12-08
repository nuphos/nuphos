// #6258: channel_read reads earlier posts on request, and a plain read after it is still empty.
// Last in the dir: its extra posts in the shared Bot chat break the reply-bar scenario when it runs before.
import { agentLog } from '../agent-log.ts'
import { transcriptPost } from '../ui.ts'

import type { Scenario } from '../ui.ts'

const scenario: Scenario = {
  name: 'a Bot reads earlier channel posts with limit and before without moving its place',
  run: async (page, stack) => {
    const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail

    if (!channelId) throw new Error('The Bot has not answered in its chat yet')
    const response = await fetch(
      `${stack.apiUrl}/agent/conversations/${channelId}/channel-messages`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          teamId: stack.teamId,
          text: 'Look back E2E_DELIVERY:history',
        }),
      },
    )

    if (!response.ok) throw new Error(`Posting failed: ${String(response.status)}`)
    await transcriptPost(page, 'POSTED E2E_DELIVERY:history').waitFor()
    const steps = Object.fromEntries(
      agentLog(stack)
        .filter((entry) => entry.event === 'channel-history')
        .map((entry) => JSON.parse(entry.detail ?? '{}') as { step: string; found: number[] })
        .map(({ step, found }) => [step, found]),
    )
    const [first, second, plain, last] = [
      steps.limit,
      steps.before,
      steps['plain-again'],
      steps['plain-last'],
    ]

    if (plain?.length !== 0 || last?.length !== 0)
      throw new Error(`A plain read after history was not empty: ${JSON.stringify(steps)}`)
    if (first?.length !== 2 || second?.length !== 2 || Math.max(...second) >= Math.min(...first))
      throw new Error(`History did not page back: ${JSON.stringify(steps)}`)
  },
}

export default scenario
