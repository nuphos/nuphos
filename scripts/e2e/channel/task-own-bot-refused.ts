// #9288: a Task inviting only the Bot above it invites itself, so no chat is opened.
import assert from 'node:assert/strict'

import { agentEvents, agentLog } from '../agent-log.ts'
import { until } from '../processes.ts'

import type { Scenario } from '../ui.ts'

export default {
  name: 'a Task that invites only the Bot above it opens no chat (#9288)',
  run: async (_page, stack) => {
    const dm = agentLog(stack).find((entry) => entry.event === 'channel')?.detail

    if (!dm) throw new Error('The Bot has not answered in its chat yet')
    const headers = {
      authorization: `Bearer ${stack.token}`,
      'content-type': 'application/json',
    }
    const members = await fetch(
      `${stack.apiUrl}/agent/conversations/${dm}/agents?teamId=${stack.teamId}`,
      { headers },
    )
    const { agents } = (await members.json()) as { agents: { sessionId: string }[] }
    const botId = agents[0]?.sessionId

    if (!botId) throw new Error('The Bot chat has no Bot')
    const call = (name: string, args: object) => `E2E_CALL ${name} ${JSON.stringify(args)}`
    const from = agentLog(stack).length
    const marker = 'E2E_DELIVERY:task-own-bot-9288'
    const invite = call('channel_create', { label: 'Report', name: 'Report', agents: [botId] })
    const start = call('create_thread', {
      label: 'Report',
      title: 'E2E report',
      prompt: `${invite} ${marker}`,
    })
    const posted = await fetch(`${stack.apiUrl}/agent/conversations/${dm}/channel-messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ teamId: stack.teamId, text: `${start} E2E_DELIVERY:bot-own-9288` }),
    })

    assert.equal(posted.status, 201)
    await until('the Task to finish', async () => agentEvents(stack).includes(`finish ${marker}`))
    const called = (name: string) =>
      JSON.stringify(
        agentLog(stack)
          .slice(from)
          .find((entry) => entry.event === 'called' && entry.name === name)?.result,
      )
    const result = called('channel_create')
    const threadId = /"threadId\\?":\\?"([0-9a-f-]{36})/u.exec(called('create_thread'))?.[1]

    assert.ok(threadId, 'create_thread started no Task')
    // Archived, so the Task ending without a report does not wake the Bot in a later scenario.
    await fetch(`${stack.apiUrl}/agent/conversations/${threadId}/archive`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ teamId: stack.teamId, archived: true }),
    })

    assert.match(result, /"isError":true/u)
    assert.match(result, /report_task/u)
  },
} satisfies Scenario
