// #4302: a nuphos_ask the agent refuses for now, as the runtime does while it loads the session.
import { agentLog } from './agent-log.ts'
import { backendLines, backendLog } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { acknowledged, askOverMcp, mcp, prompt } from './mcp-scenarios.ts'

import type { Scenario } from './ui.ts'

export const mcpRefusalScenarios: Scenario[] = [
  {
    // The prompt waits in the Task's queue and runs once, instead of being dropped. The fixture
    // refuses with the provider's 429, which takes the same path as "Loading the session…".
    name: 'a nuphos_ask the agent refuses for now runs once it is sent again',
    run: async (_page, stack) => {
      const as = client(stack.apiUrl, stack.token)
      const { tool } = mcp(as)
      const sessionId = await askOverMcp(tool, stack.teamId, 'E2E_DELIVERY:mcp-before-refusal')
      const marker = 'E2E_DELIVERY:mcp-refused-once'
      const from = backendLines()

      await tool('nuphos_ask', {
        prompt: prompt(`${marker} E2E_RATE_LIMIT_ONCE`),
        team_id: stack.teamId,
        session_id: sessionId,
        wait: false,
      })
      await acknowledged(tool, sessionId, marker)
      const starts = agentLog(stack).filter(
        (entry) => entry.event === 'start' && entry.marker === marker,
      )

      must(starts.length === 2, `the refused turn and its one rerun, got ${starts.length} starts`)
      must(
        !backendLog(from).some((line) => line.includes('mcp.ask.background_run_failed')),
        'no mcp.ask.background_run_failed',
      )
      const { messages } = (
        await as('GET', `/agent/conversations/${sessionId}?teamId=${stack.teamId}`)
      ).body as { messages: { role: string; parts?: { text?: string }[] }[] }
      const sent = messages.filter(
        (message) =>
          message.role === 'user' && message.parts?.some((part) => part.text?.includes(marker)),
      )

      must(sent.length === 1, `the prompt once in the Task, got ${sent.length}`)
    },
  },
]
