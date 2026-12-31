// A Trigger's fire whose turn ran a tool before its runtime connection dropped, end to end:
// runTurn -> runAgentForTrigger -> runClaudeCodePreviewChatTurn, with only the runtime's
// prompt, the database and identity standing in.
import '@/routes/agent'

import { afterEach, beforeEach, expect, test } from 'bun:test'

import { sessionsByConversation } from '@/lib/claude-code-preview/agent-chat-registry'
import { OpenAbConnectionLostError } from '@/lib/claude-code-preview/openab-acp-errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentTranscript } from '@/lib/test/doubles/agent-transcript'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePushNotify } from '@/lib/test/doubles/push-notify'
import { useRedis } from '@/lib/test/doubles/redis'

import { startConversationTurn } from './conversation-turn'
import { systemSender } from './message-metadata'
import { clearPendingUserMessages } from './pending-messages'
import { listPendingUserMessages } from './pending-queue'

import type { AgentConversation, AgentCredentialAccess } from './db'
import type { TeamSession } from '@/lib/claude-code-preview/team-openab-runtime'
import type * as dbActual from '@/lib/db'

const TRIGGER = '0123456789abcdef01234567'
const TEAM = 'fedcba9876543210fedcba98'
const conversation = {
  sessionId: 'task',
  userId: 'owner',
  teamId: TEAM,
  title: 'Nightly',
  firstMessage: 'Nightly check',
  credentialAccess: { awsRoleIds: [] } as unknown as AgentCredentialAccess,
  agentRuntime: 'claude-code',
  runtimeId: 'abcdefabcdefabcdefabcdef',
} as AgentConversation
/** Whether the runtime's prompt writes a file before its connection drops. */
let ranTool = true
let prompts = 0
/** The fires the Trigger shows as missed. */
const missed: Date[] = []
/** What the Trigger's owner was told. */
const nudges: { userIds: string[]; title?: string; body?: string }[] = []
/** What the turn stored in the transcript. */
const persisted: { role: string; parts: unknown[] }[][] = []

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useIdentity({
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})

const cursor = () => ({
  sort: () => cursor(),
  limit: () => cursor(),
  project: () => cursor(),
  toArray: async () => [],
})

useDb({
  db: (() => ({
    collection: (name: string) => ({
      // The Trigger is live; nothing else is stored.
      findOne: async () => (name === 'agent_triggers' ? { _id: TRIGGER } : null),
      find: () => cursor(),
      updateOne: async () => ({ matchedCount: 1, modifiedCount: 1 }),
      findOneAndUpdate: async (_filter: unknown, update: { $set?: { missedRunAt?: Date } }) => {
        if (!update.$set?.missedRunAt) return null
        missed.push(update.$set.missedRunAt)

        // The Trigger as it was before the write: no earlier missed run, so its owner is told.
        return {
          _id: TRIGGER,
          name: 'Nightly',
          userId: 'owner',
          teamId: TEAM,
          targetSessionId: 'task',
        }
      },
    }),
  })) as unknown as typeof dbActual.db,
})
usePushNotify({
  notifyNudge: (userIds, push) => {
    nudges.push({ userIds, title: push.title, body: push.body })
  },
})
useAgentDb({
  agentMessages: () => ({ findOne: async () => null, find: () => cursor() }),
  getConversationBySessionId: async () => conversation,
  getConversationWithMessages: async () => ({ conversation, messages: [] }),
  appendTranscriptMessages: async (args) => {
    persisted.push(args.messages)

    return { isNew: false, count: args.messages.length }
  },
})
useAgentTranscript({
  persistAcceptedConversationTurn: async () => ({ isNew: false }),
})
useClaudeCodePreviewRuntime({
  resolveConversationChatRuntime: async () => ({
    runtime: 'claude-code',
    endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'test' },
  }),
  runClaudeCodePreviewPrompt: async (args) => {
    prompts += 1
    if (ranTool) {
      args.onTextDelta('Writing the report.')
      args.onAgentUpdate?.({
        kind: 'tool',
        toolCallId: 'write',
        title: 'Write file',
        status: 'completed',
        rawInput: { path: 'report.md' },
        rawOutput: 'saved',
      })
    }
    // The runtime admitted the prompt, then its connection dropped.
    throw new OpenAbConnectionLostError('The computer running this agent is offline', true)
  },
})

/** The runtime came back idle with no outcome for the turn: it restarted. */
function reattachRestarted() {
  sessionsByConversation.set(`${TEAM}:task`, {
    openabSessionId: 'sess-1',
    reattached: Promise.resolve(true),
    client: {
      // The prompt reached the agent.
      reclaimPrompt: async () => false,
      getSessionExecutionState: async () => ({ state: 'idle' }),
    },
  } as unknown as TeamSession)
}

async function fire() {
  const { run } = await startConversationTurn(
    { userId: 'owner', teamId: TEAM, targetSessionId: 'task', messageId: 'fire', locale: 'en' },
    conversation,
    'Nightly check',
    'agent.resource',
    systemSender({ kind: 'trigger', triggerId: TRIGGER }, 'Nightly check'),
  )
  const finishReason = await run

  // The restart check runs after the turn settles.
  await Bun.sleep(20)

  return finishReason
}

const queued = async () => (await listPendingUserMessages('owner', 'task')).map((m) => m.id)

beforeEach(() => {
  prompts = 0
  missed.length = 0
  nudges.length = 0
  persisted.length = 0
  reattachRestarted()
})
afterEach(async () => {
  sessionsByConversation.delete(`${TEAM}:task`)
  await clearPendingUserMessages('owner', 'task')
})

test('a Trigger fire whose turn already wrote a file is not queued again after a restart', async () => {
  ranTool = true

  expect(await fire()).toMatch(/^connection-lost/)
  expect(prompts).toBe(1)
  expect(persisted.at(-1)?.at(-1)?.parts).toContainEqual(
    expect.objectContaining({ toolCallId: 'write', state: 'output-available', output: 'saved' }),
  )
  // Running it again would write the file a second time.
  expect(await queued()).toEqual([])
  // The Trigger shows it as missed, so its owner hears of it and the next good run clears it.
  expect(missed).toHaveLength(1)
  // Its tools ran, so the owner is told it was cut off, not that it did not run.
  expect(nudges).toEqual([
    {
      userIds: ['owner'],
      title: 'Trigger run cut off',
      body: expect.stringMatching(
        /^Nightly started at .+ and a restart cut it off after it ran tools\. Check what it did before running it again\.$/,
      ),
    },
  ])
})

// #5370: a fire cut off before it produced anything still runs again.
test('a Trigger fire a restart cut off before any output goes back to the queue', async () => {
  ranTool = false

  expect(await fire()).toBe('connection-lost')
  expect(prompts).toBe(1)
  expect(await queued()).toEqual(['fire'])
  expect(missed).toEqual([])
  expect(nudges).toEqual([])
})
