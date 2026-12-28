// An answer whose turn the provider refused with 429. The turn did not run, so the
// answer never reached the agent, but it is not lost either: it waits in the queue
// and the question stays answered, whichever agent relayed the provider's refusal.
import '@/routes/agent'

import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { CodexTurnFailedError } from '@/lib/claude-code-preview/codex-turn-failure'
import { OpenAbRpcError } from '@/lib/claude-code-preview/openab-acp-errors'
import { markTurnProduced } from '@/lib/claude-code-preview/runtime-refusal'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useTriggerRunExecute } from '@/lib/test/doubles/trigger-run-execute'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { systemSender } from './message-metadata'
import {
  buildPendingUserMessage,
  clearPendingUserMessages,
  enqueuePendingUserMessage,
} from './pending-messages'
import { listPendingUserMessages } from './pending-queue'

import type { AgentConversation } from './db'
import type { InputRequest } from './db/pending-decision'

let memory = portabilityDb()
const OWNER = new ObjectId().toHexString()
let refuse: () => never = () => {
  throw new Error('no refusal set')
}
let turns = 0

useDb({ db: () => memory })
useIdentity({ getTeamMembership: () => Promise.resolve({ role: 'member' }) })
useCredentialOptions({ getAgentCredentialOptions: () => Promise.resolve({} as never) })
useTriggerRunExecute({
  executeAgentForTrigger: () => {
    turns++

    return refuse()
  },
})

const { startQueuedTurn } = await import('@/lib/agent/queued-turn')
const { installQueuedTurnStarter } = await import('@/lib/agent/session-released')

installQueuedTurnStarter(startQueuedTurn)

/** How Claude Code's adapter relays the provider's 429, through the gateway's -32603. */
const claudeRateLimited = () =>
  new OpenAbRpcError('Internal error: API Error: 429 {"type":"error"}', -32603, {
    code: -32603,
    message:
      'Internal error: API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}',
  })

/** How codex-acp relays it, after its own retries. */
const codexRateLimited = () =>
  new CodexTurnFailedError('exceeded retry limit, last status: 429 Too Many Requests\n\n')

const REQUEST_ID = 'req-1'
const question = (): InputRequest => ({
  id: REQUEST_ID,
  category: 'preference',
  question: 'Which regions?',
  status: 'open',
  askedAt: new Date(),
})

const queueAnswer = () =>
  enqueuePendingUserMessage(OWNER, 'bot', {
    ...buildPendingUserMessage({
      renderedText: `Your question (requestId ${REQUEST_ID}) was answered from the Inbox.`,
      source: 'agent.resource',
      actorUserId: OWNER,
      metadata: systemSender({ kind: 'nuphos', subkind: 'decision' }, 'Nuphos'),
    }),
    answers: question(),
  })

const stored = () => memory.rows('agent_conversations')[0] as AgentConversation

beforeEach(async () => {
  turns = 0
  memory = portabilityDb()
  memory.rows('agent_conversations').push({
    _id: 'bot',
    sessionId: 'bot',
    userId: OWNER,
    teamId: 'team',
    title: 'Release Bot',
    claudeCodePreview: true,
    runtimeId: 'r',
  })
  await clearPendingUserMessages(OWNER, 'bot')
})

for (const [agent, error] of [
  ['Claude Code', claudeRateLimited],
  ['Codex', codexRateLimited],
] as const)
  test(`an answer refused with 429 by ${agent}'s provider waits instead of being asked again`, async () => {
    refuse = () => {
      throw error()
    }
    await queueAnswer()
    // A failure the queue reports is also rethrown to its caller; the state it left is the point.
    await startQueuedTurn(OWNER, 'bot').catch(() => null)
    await Bun.sleep(50)

    expect(turns).toBe(1)
    // The turn did not run, so the answer is still to be delivered...
    expect(await listPendingUserMessages(OWNER, 'bot')).toHaveLength(1)
    // ...and the person is not asked the same question again.
    expect(stored().inputRequests ?? []).toHaveLength(0)
  })

// A 429 is only proof the turn never ran when the turn produced nothing. Claude Code reports one
// after its own retries on any model call in the turn, so it can arrive once the agent has
// already run a tool. Resending then replays the whole message and the tool runs twice.
test('a 429 after the turn has run a tool is recorded, not sent again', async () => {
  refuse = () => {
    // What the turn does with what it produced: it marks its own error, then throws.
    const error = claudeRateLimited()

    markTurnProduced(error)

    throw error
  }
  await queueAnswer()
  await startQueuedTurn(OWNER, 'bot').catch(() => null)
  await Bun.sleep(50)

  expect(turns).toBe(1)
  // Nothing waits in the queue, so no later turn can replay the message and run the tool again.
  expect(await listPendingUserMessages(OWNER, 'bot')).toHaveLength(0)
})

// Anchored to each adapter's own form, or any notice quoting a 429 would wait here forever.
for (const [what, error] of [
  [
    'an MCP server quoting an upstream 429',
    () =>
      new OpenAbRpcError('Internal error: Tool failed: fetch returned HTTP 429', -32603, {
        code: -32603,
        message: 'Internal error: Tool failed: fetch returned HTTP 429',
      }),
  ],
  ['a plain error that mentions 429', () => new Error('wrote 429 rows')],
] as const)
  test(`${what} is not a provider rate limit`, async () => {
    refuse = () => {
      throw error()
    }
    await queueAnswer()
    await startQueuedTurn(OWNER, 'bot').catch(() => null)
    await Bun.sleep(50)

    expect(turns).toBe(1)
    expect(await listPendingUserMessages(OWNER, 'bot')).toHaveLength(0)
  })
