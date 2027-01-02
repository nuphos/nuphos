import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { logJobFailure } from '@/lib/agent/trigger-scheduler'
import { logError } from '@/lib/observability'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { recordTriggerRunFailure } from '@/routes/agent/trigger-run-observability'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { runClaudeCodePreviewPrompt } from './agent-chat-runtime'
import { OpenAbRpcError } from './openab-acp-errors'
import { PROVIDER_UNREACHABLE_MESSAGE, plainTurnFailure } from './plain-failure'

import type { TeamPreviewClient } from './team-openab-runtime'
import type { AgentRunTrace } from '@/routes/agent/types'

const endpoint = {
  url: 'wss://runtime.invalid/acp',
  authKey: 'transport-fixture',
  provider: 'opencode' as const,
}
const noop = () => {}
/** OpenCode 2 with nothing listening at the model's base URL. */
const refused = (code = 'ECONNREFUSED') => {
  const said = `Internal error: ${code}: Unable to connect. Is the computer able to access the url?`

  return new OpenAbRpcError(
    `**Internal Error** (code: -32603)\n${said}\n> {"errorName":"provider.transport","service":"session"}`,
    -32603,
    { code: -32603, message: said },
  )
}
let promptError: Error
let model: string
const client = {
  loadSession: async () => ({ alive: true }),
  prompt: async () => {
    throw promptError
  },
  getSessionConfigOptions: async () => ({
    configOptions: [{ id: 'model', name: 'Model', currentValue: model, options: [] }],
  }),
  onSessionUpdate: () => noop,
  onSessionPermission: () => noop,
  onClosed: () => noop,
  onRetired: () => noop,
} as unknown as TeamPreviewClient
let acquire: ReturnType<typeof spyOn>

useAgentDb({
  getConversationPreviewAttachment: async () => ({
    openabSessionId: 'session',
    runtimeUrl: endpoint.url,
  }),
  consumeConversationRetracted: async () => false,
  consumeConversationWorkLost: async () => null,
})
useDb({ db: () => ({ collection: () => ({ findOne: async () => null }) }) })
useSessionExecutionState({
  probeExecutionState: async () => ({ schemaVersion: 2, actions: { send: true } }),
})
beforeEach(() => {
  sessionsByConversation.set('team:conversation', {
    teamId: 'team',
    conversationId: 'conversation',
    userId: 'user',
    locale: 'en-US',
    openabSessionId: 'session',
    endpoint,
    client,
    mcpServers: [],
    contextDeliveredAt: Date.now(),
  })
  acquire = spyOn(registry, 'acquire').mockResolvedValue(client)
})
afterEach(() => {
  acquire.mockRestore()
  sessionsByConversation.delete('team:conversation')
})

const failedTurn = () =>
  runClaudeCodePreviewPrompt({
    teamId: 'team',
    conversationId: 'conversation',
    userId: 'user',
    locale: 'en-US',
    message: '',
    text: 'Continue',
    endpoint,
    signal: new AbortController().signal,
    onTextDelta: noop,
  }).then(
    () => {
      throw new Error('the turn did not fail')
    },
    (error: unknown) => error as Error,
  )

// The level the channel, queued and Trigger paths log a failed turn at.
async function levels(error: Error) {
  const logged: [string, string][] = []
  const spies = (['warn', 'error'] as const).map((level) =>
    spyOn(console, level).mockImplementation((line: unknown) => {
      const event = /"event":"([^"]+)"/u.exec(String(line))?.[1]

      if (event) logged.push([event, level])
    }),
  )

  try {
    logError('agent.channel.turn_failed', error)
    logError('agent.pending_messages.queued_turn_failed', error)
    recordTriggerRunFailure(
      error,
      { requestId: 'r', userId: 'user', sessionId: 's' } as AgentRunTrace,
      'trigger',
    )
    await logJobFailure(undefined, error)
  } finally {
    for (const spy of spies) spy.mockRestore()
  }

  return logged
}

const all = (level: string): [string, string][] => [
  ['agent.channel.turn_failed', level],
  ['agent.pending_messages.queued_turn_failed', level],
  ['agent.trigger.request.error', level],
  ['agent.trigger_scheduler.job_failed', level],
]

test('a user’s own custom endpoint being down is a warning, said plainly', async () => {
  model = 'nuphos-custom/glm-4.6'
  promptError = refused()
  const error = await failedTurn()

  expect(await levels(error)).toEqual(all('warn'))
  expect(plainTurnFailure(error)).toBe(PROVIDER_UNREACHABLE_MESSAGE)
})

// The wording OpenCode 2 gave in a local run.
test('OpenCode’s other name for a refused connection is the same', async () => {
  model = 'nuphos-custom/glm-4.6'
  promptError = refused('ConnectionRefused')

  expect(await levels(await failedTurn())).toEqual(all('warn'))
})

// OpenCode 1.x names no code: the words of a local run with nothing on the port.
test('OpenCode 1.x wording for a refused connection is the same', async () => {
  model = 'nuphos-custom/glm-4.6'
  promptError = refused('Cannot connect to API')
  const error = await failedTurn()

  expect(await levels(error)).toEqual(all('warn'))
  expect(plainTurnFailure(error)).toBe(PROVIDER_UNREACHABLE_MESSAGE)
})

test('a refused connection to any other provider stays an error', async () => {
  model = 'anthropic/claude-sonnet'
  promptError = refused()

  expect(await levels(await failedTurn())).toEqual(all('error'))
})

test.each([
  ['the backend’s own', new Error('connect ECONNREFUSED 127.0.0.1:27017')],
  ['another agent', new OpenAbRpcError('**Internal Error** (code: -32603)\nboom', -32603)],
])('%s failure on a custom model stays an error', async (_name, failure) => {
  model = 'nuphos-custom/glm-4.6'
  promptError = failure

  expect(await levels(await failedTurn())).toEqual(all('error'))
})
