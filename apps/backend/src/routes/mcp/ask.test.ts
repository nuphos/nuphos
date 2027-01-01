// Same init-order guard as the sibling preview tests.
import '@/routes/agent'

import { beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { buildPendingUserMessage } from '@/lib/agent/pending-messages'
import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useClaimOrEnqueue } from '@/lib/test/doubles/claim-or-enqueue'
import { useConversationComputer } from '@/lib/test/doubles/conversation-computer'
import { useDb } from '@/lib/test/doubles/db'
import { useDecisionAnswer } from '@/lib/test/doubles/decision-answer'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { usePendingQueue } from '@/lib/test/doubles/pending-queue'
import { useMessageAttribution } from '@/lib/test/doubles/message-attribution'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { useRuntimeModels } from '@/lib/test/doubles/runtime-models'
import { useSessionReleased } from '@/lib/test/doubles/session-released'
import { useFakeRuntimeRequests } from '@/lib/test/doubles/runtime-request-store'
import { useTriggerRunExecute } from '@/lib/test/doubles/trigger-run-execute'
import { signIn } from '@/lib/test/sign-in'

import type { AgentConversation } from '@/lib/agent/db'
import type { PendingUserMessage } from '@/lib/agent/pending-message-types'
import type { McpCallContext } from '@/routes/mcp/types'

const session = (userId = 'a'.repeat(24)) =>
  ({ sessionId: 's1', userId, teamId: 't1', title: 'Fix the importer' }) as AgentConversation

let stored: AgentConversation | null
let participant: boolean
let answered: { requestId: string; answer: unknown; actor: string }[]
let answeredByAgent: unknown[] = []
let answeredVersions: (string | undefined)[] = []
// The kind of sender each answer was given as.
let answeredAs: (string | undefined)[]
let answeredVia: (string | undefined)[]
let refuse: AppError | undefined
let runs: Record<string, unknown>[]
let finishRun: () => void
let events: { event: string; data?: Record<string, unknown> }[]
let claims: { userId: string; actorUserId?: string }[]
// Full Access as each new session was given it, in order with the runs started.
let steps: string[]
let bots: Record<string, AgentConversation>
// The caller's most recent standalone Task, as the app's next new chat would start from it.
let last: AgentConversation | null
let lastQuery: Record<string, unknown> | undefined
// The runtime refuses the next run, as admission does while it loads the session.
let refuseRun: AppError | undefined
// What the claim took from the queue for this turn.
let carried: PendingUserMessage[]
// The queue's write fails, and what the conversation then keeps.
let queueDown = false
let kept: { id: string; role: string; parts: { type: string; text?: string }[] }[] = []
let requeued: { carried: PendingUserMessage[]; queued?: PendingUserMessage }[]

// Only a real-looking team id is looked up; 't1' never is.
useDb({
  db: () => ({
    collection: () => ({ findOne: async () => ({ encryption: { state: 'on' } }) }),
  }),
})
useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) as never })
useMessageAttribution({
  createMessageMetadata: async (userId, _source, _device, cliToken, via) =>
    ({
      version: 1,
      sender: cliToken
        ? { type: 'agent', id: cliToken.id, displayName: cliToken.name }
        : { type: 'user', id: userId, displayName: 'Ada' },
      ...(via ? { via } : {}),
    }) as never,
})
// The caller's runtimes: r1 is theirs to use; any other is gone.
useRuntimeCatalog({
  requireRuntimeInstance: async (_team, id) => {
    if (id !== 'r1')
      throw new AppError(404, 'runtime_not_found', 'This agent is no longer available to you.')

    return { id, status: 'active' } as never
  },
})
// What agent r1 offers.
useRuntimeModels({
  runtimeModelCatalog: async () => ({
    models: [
      { id: 'gpt-5', name: 'GPT-5' },
      { id: 'gpt-5-mini', name: 'GPT-5 mini' },
    ],
    controls: {
      effort: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
      fast: [],
    },
  }),
})
useConversationComputer({ canReplyIn: async () => participant })
useDecisionAnswer({
  answerDecision: async ({ requestId, answer, actor, byAgent, expectedVersion }) => {
    if (refuse) throw refuse
    answeredByAgent.push(byAgent)
    answeredVersions.push(expectedVersion)
    answered.push({ requestId, answer, actor: actor.id })
    answeredAs.push(actor.sent?.sender?.type)
    answeredVia.push(actor.sent?.via)
  },
})
let running = false
let queuedBehind: Partial<PendingUserMessage>[] | undefined

useAgentRunStore({ getActiveAgentRunForSession: async () => (running ? {} : null) })
usePendingQueue({
  listPendingUserMessages: async () => (queuedBehind ?? []) as PendingUserMessage[],
})
useClaimOrEnqueue({
  claimAgentRunOrEnqueue: async ({ userId, message }) => {
    claims.push({ userId, actorUserId: message.actorUserId })
    if (queuedBehind) return { mode: 'queued' }

    return { mode: 'run', release: () => undefined, carried }
  },
})
useAutoModeStore({
  startMode: async (sessionId, userId, start) => {
    const enabled = start !== 'ask'

    steps.push(`mode ${sessionId} ${userId} ${enabled}`)

    return enabled
  },
})
const runtimeRequests = useFakeRuntimeRequests()

useSessionReleased({
  requeueTurnQueue: async (_userId, _sessionId, rest, queued) => {
    if (queueDown) throw new Error('The message could not be kept in the queue. Send it again.')
    requeued.push({ carried: rest, queued })
  },
})

useTriggerRunExecute({
  executeAgentForTrigger: async (params) => {
    steps.push(`run ${params.sessionId}`)
    runs.push(params as unknown as Record<string, unknown>)
    if (refuseRun) throw refuseRun
    await new Promise<void>((resolve) => {
      finishRun = resolve
    })

    return { status: 'completed', finishReason: 'stop' } as never
  },
})
useAgentDb({
  agentConversations: (() => ({
    findOne: async (query: Record<string, unknown>) => {
      lastQuery = query

      return last
    },
  })) as never,
  getConversationBySessionId: async (id) => bots[id] ?? stored,
  // Its owner reads it too, as the real lookup lets them.
  getReadableConversation: async (_session, viewer) =>
    participant || stored?.userId === viewer ? stored : null,
  recordAgentEvent: ({ event, data }) => {
    events.push({ event, data })
  },
  getConversationWithMessages: async () =>
    stored && {
      conversation: stored,
      messages: [{ role: 'assistant', parts: [{ type: 'text', text: 'Old.' }] }] as never,
    },
  // The answer is the newest assistant message alone, not a scan of the transcript.
  getLatestAssistantMessage: async () =>
    (kept.findLast((message) => message.role === 'assistant') ?? {
      role: 'assistant',
      parts: [{ type: 'text', text: 'Done.' }],
    }) as never,
  appendConversationMessages: (async (args: { messages: typeof kept }) => {
    kept.push(...args.messages)

    return true
  }) as never,
})

const { nuphosAsk } = await import('./ask')
const { nuphosCheck } = await import('./check')
const { toolsForContext } = await import('./tools')
const ME = 'a'.repeat(24)
const ctx = { userId: ME, principal: signIn(ME) }
const body = (result: { structuredContent?: unknown }) =>
  result.structuredContent as Record<string, any>
const answer = { prompt: 'eu', team_id: 't1', session_id: 's1', request_id: 'q1' }

beforeEach(() => {
  stored = session()
  participant = false
  answered = []
  answeredVersions = []
  answeredAs = []
  answeredVia = []
  refuse = undefined
  runs = []
  events = []
  claims = []
  queuedBehind = undefined
  running = false
  steps = []
  bots = {}
  last = null
  lastQuery = undefined
  finishRun = () => undefined
  refuseRun = undefined
  requeued = []
  carried = []
  queueDown = false
  kept = []
})

describe('nuphos_ask request_id', () => {
  test('answers the open question instead of sending a message', async () => {
    const result = body(await nuphosAsk(answer, ctx))

    expect(result).toMatchObject({ status: 'running', session_id: 's1' })
    expect(answered).toEqual([{ requestId: 'q1', answer: { text: 'eu' }, actor: ME }])
    expect(answeredVia).toEqual(['mcp'])
    expect(runs).toEqual([])
    expect(events).toEqual([{ event: 'decision.answered', data: { requestId: 'q1', via: 'mcp' } }])
  })

  test('forwards expected_version to the answer resolution', async () => {
    await nuphosAsk({ ...answer, expected_version: 'version-1' }, ctx)

    expect(answeredVersions).toEqual(['version-1'])
  })

  test('records which CLI token answered', async () => {
    const cliToken = { token: 'x', principal: { id: 'tok-1', kind: 'personal' } }

    await nuphosAsk(answer, { ...ctx, cliToken } as unknown as McpCallContext)
    expect(events[0]?.data).toEqual({ requestId: 'q1', via: 'mcp', cliTokenId: 'tok-1' })
  })

  test('says when an agent token, not the person, answered', async () => {
    answeredByAgent = []
    const principal = { id: 'bot-1', kind: 'agent', userId: ME, teamId: 't1', name: 'Deploy Bot' }

    await nuphosAsk(answer, ctx)
    await nuphosAsk(answer, { userId: ME, principal: signIn(ME, principal as never) })

    expect(answeredByAgent).toEqual([false, true])
  })

  test('a question that must be answered in its own card is a tool error', async () => {
    refuse = new AppError(400, 'decision_not_answerable', 'Answer this question in its own card')
    const result = await nuphosAsk(answer, ctx)

    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ text: 'Answer this question in its own card' })
  })

  test('a changed question is refused with decision_changed, distinct from no longer open', async () => {
    refuse = new AppError(409, 'decision_changed', 'This question changed after it was read.')
    const changed = await nuphosAsk({ ...answer, expected_version: 'old-version' }, ctx)

    expect(changed.isError).toBe(true)
    expect(changed.structuredContent).toEqual({
      error: { code: 'decision_changed', message: 'This question changed after it was read.' },
    })
    expect(changed.content[0]).toMatchObject({ text: expect.stringContaining('decision_changed') })

    refuse = new AppError(409, 'decision_already_answered', 'This question is no longer open')
    const closed = await nuphosAsk(answer, ctx)

    expect(closed.isError).toBe(true)
    expect(closed.structuredContent).toEqual({
      error: { code: 'decision_already_answered', message: 'This question is no longer open' },
    })
    expect(answered).toEqual([])
  })

  test('expected_version is refused without request_id', async () => {
    const result = await nuphosAsk(
      { prompt: 'Go', team_id: 't1', session_id: 's1', expected_version: 'v1' },
      ctx,
    )

    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining('expected_version'),
    })
  })
})

describe('nuphos_ask while the session is queued', () => {
  test('behind a usage-held head with no run, it says so instead of "already working"', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString()

    queuedBehind = [{ usageHold: { until } }]
    const result = body(
      await nuphosAsk({ prompt: 'status?', team_id: 't1', session_id: 's1' }, ctx),
    )

    expect(result).toMatchObject({ status: 'running', held: { reason: 'usage_limit', until } })
    expect(result.progress.message).toContain('waiting for its usage limit')
    expect(result.progress.message).not.toContain('already working')
  })

  test('with a run in progress, the prompt is handed to it', async () => {
    queuedBehind = [{ usageHold: { until: new Date(Date.now() + 3_600_000).toISOString() } }]
    running = true
    const result = body(
      await nuphosAsk({ prompt: 'status?', team_id: 't1', session_id: 's1' }, ctx),
    )

    expect(result.held).toBeUndefined()
    expect(result.progress.message).toContain('already working')
  })

  test('behind a head that is not held, it is just queued', async () => {
    queuedBehind = [{}]
    const result = body(
      await nuphosAsk({ prompt: 'status?', team_id: 't1', session_id: 's1' }, ctx),
    )

    expect(result.held).toBeUndefined()
    expect(result.progress.message).toContain('is queued')
  })
})

describe('nuphos_check while the session is queued', () => {
  test('a queued prompt is still running, not completed with the previous answer', async () => {
    queuedBehind = [{ source: 'mcp' }]
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result).toMatchObject({ status: 'running' })
    expect(result.answer).toBeUndefined()
    expect(result.progress.message).toContain('is queued')
  })

  // No turn the owner's queue starts takes it, so waiting for it would never end.
  test('a teammate’s queued prompt does not hold back the owner’s answer', async () => {
    stored = session(ME)
    queuedBehind = [{ source: 'mcp', actorUserId: 'teammate' }]
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result).toMatchObject({ status: 'completed', answer: 'Done.' })
  })
})

describe('nuphos_ask on a teammate’s session', () => {
  test('is not found for someone who cannot reply in it', async () => {
    stored = session('owner')
    const result = await nuphosAsk(answer, ctx)

    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ text: 'Session not found: s1' })
    expect(answered).toEqual([])
  })

  test('a participant may answer, and their turn runs in the owner’s session', async () => {
    stored = session('owner')
    participant = true

    expect(body(await nuphosAsk(answer, ctx)).status).toBe('running')
    expect(answered).toHaveLength(1)

    const sent = nuphosAsk({ prompt: 'Use eu.', team_id: 't1', session_id: 's1', wait: false }, ctx)

    expect(body(await sent)).toMatchObject({ status: 'running', session_id: 's1' })
    // Marked, so it is not taken for one typed in a Nuphos app.
    expect((runs[0]!.messages as { metadata: unknown }[]).at(-1)!.metadata).toMatchObject({
      sender: { type: 'user', id: ME },
      via: 'mcp',
    })
    // The session's queue is its owner's; the message stays the participant's.
    expect(claims).toEqual([{ userId: 'owner', actorUserId: ME }])
    expect(runs[0]).toMatchObject({
      userId: ME,
      conversationOwnerUserId: 'owner',
      sessionId: 's1',
      source: 'mcp',
    })
    finishRun()
  })

  test('a session in another team is not found', async () => {
    stored = { ...session('owner'), teamId: 't2' } as AgentConversation
    participant = true

    expect((await nuphosAsk(answer, ctx)).isError).toBe(true)
  })
})

describe('nuphos_ask with a Bot’s agent token', () => {
  test('the message is the Bot’s', async () => {
    const principal = { id: 'bot-1', kind: 'agent', userId: ME, teamId: 't1', name: 'Deploy Bot' }
    const bot = {
      userId: ME,
      principal: signIn(ME, principal),
      cliToken: { principal, token: 'nup_bot' },
    } as never
    const sent = nuphosAsk({ prompt: 'Go.', team_id: 't1', session_id: 's1', wait: false }, bot)

    expect(body(await sent).status).toBe('running')
    expect(runs[0]).toMatchObject({ userId: ME })
    expect((runs[0]!.messages as { metadata: unknown }[]).at(-1)!.metadata).toMatchObject({
      sender: { type: 'agent', id: 'bot-1', displayName: 'Deploy Bot' },
    })
    finishRun()
  })

  test.each([
    ['an unbound agent token', { id: 'a', kind: 'agent', teamId: 't1', name: 'Agent' }],
    [
      'a Bot-bound token',
      { id: 'b', kind: 'agent', teamId: 't1', botSessionId: 'b1', name: 'Bot' },
    ],
    ['a personal CLI token', { id: 'p', kind: 'personal', name: 'Laptop' }],
  ])('a run started with %s carries no bearer of its own', async (_, principal) => {
    const caller = {
      userId: ME,
      principal: signIn(ME, principal),
      cliToken: { principal, token: 'nup_caller' },
    } as never

    await nuphosAsk({ prompt: 'Go.', team_id: 't1', session_id: 's1', wait: false }, caller)

    expect(runs[0]).not.toHaveProperty('nuphosToken')
    expect(JSON.stringify(runs[0])).not.toContain('nup_caller')
    finishRun()
  })
})

describe('nuphos_ask wait', () => {
  test('false returns once the turn is accepted; the default waits for the answer', async () => {
    // A new session is returned only once it is stored, so a check finds it.
    stored = null
    const starting = nuphosAsk({ prompt: 'Go.', team_id: 't1', wait: false }, ctx)
    let returned = false

    void starting.then(() => {
      returned = true
    })
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(returned).toBe(false)
    stored = session()
    expect(body(await starting).status).toBe('running')
    expect(runs).toHaveLength(1)
    finishRun()

    stored = session()
    const waiting = nuphosAsk({ prompt: 'Go.', team_id: 't1', session_id: 's1' }, ctx)

    await new Promise((resolve) => setTimeout(resolve, 20))
    finishRun()
    expect(body(await waiting)).toMatchObject({ status: 'completed', answer: 'Done.' })
  })
})

describe('nuphos_ask runtime_id', () => {
  test('starts a new session on the chosen agent', async () => {
    stored = null
    const starting = nuphosAsk({ prompt: 'Go.', team_id: 't1', runtime_id: 'r1', wait: false }, ctx)

    await new Promise((resolve) => setTimeout(resolve, 20))
    stored = session()
    expect(body(await starting).status).toBe('running')
    expect(runs[0]).toMatchObject({ runtimeId: 'r1' })
    // No queue holds a new session yet to send a refused first turn again.
    expect(runs[0]?.clientResendsRefusal).toBeUndefined()
    finishRun()
  })

  test('refuses an agent the caller cannot use before anything runs', async () => {
    stored = null

    const result = await nuphosAsk({ prompt: 'Go.', team_id: 't1', runtime_id: 'r9' }, ctx)

    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ text: 'This agent is no longer available to you.' })
    expect(claims).toEqual([])
    expect(runs).toEqual([])
  })

  test('an existing session keeps its own agent', async () => {
    const result = await nuphosAsk(
      { prompt: 'Go.', team_id: 't1', session_id: 's1', runtime_id: 'r1' },
      ctx,
    )

    expect(result.isError).toBe(true)
    expect(runs).toEqual([])
  })
})

describe('nuphos_ask model and effort', () => {
  test('a new session on a chosen agent starts on the model and effort asked for', async () => {
    stored = null
    const starting = nuphosAsk(
      {
        prompt: 'Go.',
        team_id: 't1',
        runtime_id: 'r1',
        model: 'gpt-5-mini',
        effort: 'high',
        wait: false,
      },
      ctx,
    )

    await new Promise((resolve) => setTimeout(resolve, 20))
    stored = session()
    expect(body(await starting).status).toBe('running')
    expect(runs[0]).toMatchObject({
      runtimeId: 'r1',
      initialSessionConfig: { model: 'gpt-5-mini', effort: 'high' },
    })
    finishRun()
  })

  test('a value the agent does not offer is refused with its choices, before anything runs', async () => {
    stored = null
    const result = await nuphosAsk(
      { prompt: 'Go.', team_id: 't1', runtime_id: 'r1', model: 'gpt-9' },
      ctx,
    )

    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({
      text: 'model "gpt-9" is not offered by this agent. Choose one of: gpt-5 (GPT-5), gpt-5-mini (GPT-5 mini).',
    })
    expect(claims).toEqual([])
    expect(runs).toEqual([])
  })

  test('model and effort need a runtime_id, and only start a new session', async () => {
    stored = null
    const loose = await nuphosAsk({ prompt: 'Go.', team_id: 't1', effort: 'high' }, ctx)

    expect(loose.content[0]).toMatchObject({ text: expect.stringContaining('need a runtime_id') })

    stored = session()
    const later = await nuphosAsk(
      { prompt: 'Go.', team_id: 't1', session_id: 's1', model: 'gpt-5' },
      ctx,
    )

    expect(later.content[0]).toMatchObject({
      text: expect.stringContaining('nuphos_update_session'),
    })
    expect(runs).toEqual([])
  })
})

/** Starts a new session without waiting for its turn, as the tests above do. */
async function startNew(args: Record<string, unknown>, caller: McpCallContext = ctx) {
  stored = null
  const starting = toolsForContext(caller).nuphos_ask!({
    prompt: 'Go.',
    team_id: 't1',
    wait: false,
    ...args,
  })

  await new Promise((resolve) => setTimeout(resolve, 20))
  const id = runs.at(-1)?.sessionId

  stored = session()
  const result = await starting

  finishRun()

  return { result, id }
}

describe('nuphos_ask full_access', () => {
  test('a new session starts in the chosen mode before its first turn runs', async () => {
    for (const fullAccess of [true, false]) {
      steps = []
      const { result, id } = await startNew({ full_access: fullAccess })

      expect(body(result).status).toBe('running')
      expect(steps).toEqual([`mode ${String(id)} ${ME} ${fullAccess}`, `run ${String(id)}`])
    }
    expect(events).toEqual([{ event: 'auth.bypass_enabled', data: { via: 'mcp' } }])
  })

  test('omitted, a new session starts with Full Access, as a new Task in the app does', async () => {
    const { id } = await startNew({})

    expect(steps).toEqual([`mode ${String(id)} ${ME} true`, `run ${String(id)}`])
  })

  test('only a new session takes it, so a caller cannot grant it on one they do not own', async () => {
    // Their own session: changed as in the app, with nuphos_update_session.
    const own = await nuphosAsk(
      { prompt: 'Go.', team_id: 't1', session_id: 's1', full_access: true },
      ctx,
    )

    expect(own.content[0]).toMatchObject({ text: expect.stringContaining('nuphos_update_session') })

    // A teammate's session they may reply in: only its owner sets its mode.
    stored = session('owner')
    participant = true
    const theirs = await nuphosAsk(
      { prompt: 'Go.', team_id: 't1', session_id: 's1', full_access: true },
      ctx,
    )

    expect(theirs.isError).toBe(true)
    expect(steps).toEqual([])
    expect(runs).toEqual([])
  })
})

describe('nuphos_ask request_id on a tool authorization', () => {
  const waiting = (userId: string) =>
    runtimeRequests.records.set('s1:w1', {
      wait: {
        waitId: 'w1',
        userId,
        sessionId: 's1',
        kind: 'agent-permission',
        ref: 'call-1',
        createdAt: 1,
      },
      decision: null,
    })

  test("approve and deny decide it as the app's card does, and run nothing new", async () => {
    for (const [word, decision] of [
      ['approve', 'approved'],
      ['Deny', 'rejected'],
    ]) {
      waiting(ME)
      const result = body(await nuphosAsk({ ...answer, request_id: 'w1', prompt: word }, ctx))

      expect(result).toMatchObject({ status: 'running', session_id: 's1' })
      expect(runtimeRequests.records.get('s1:w1')?.decision?.payload).toEqual({ decision })
      runtimeRequests.records.clear()
    }
    expect(answered).toEqual([])
    expect(runs).toEqual([])
    expect(events.map((e) => e.data?.decision)).toEqual(['approved', 'rejected'])
  })

  test('any answer but approve or deny is refused and leaves it pending', async () => {
    waiting(ME)
    for (const prompt of ['sure, go ahead', 'yes']) {
      const result = await nuphosAsk({ ...answer, request_id: 'w1', prompt }, ctx)

      expect(result.isError).toBe(true)
    }
    expect(runtimeRequests.records.get('s1:w1')?.decision).toBeNull()
  })

  test('a decisions-only token cannot approve a tool authorization', async () => {
    waiting(ME)
    const result = await nuphosAsk(
      { ...answer, request_id: 'w1', prompt: 'approve' },
      { ...ctx, scopes: ['decisions'] },
    )

    expect(result.isError).toBe(true)
    const message = result.content[0]?.type === 'text' ? result.content[0].text : ''

    expect(message).toContain('decisions scope')
    expect(message).toContain('tool call')
    expect(runtimeRequests.records.get('s1:w1')?.decision).toBeNull()
    expect(answered).toEqual([])
    expect(events).toEqual([])
  })

  test('expected_version on a tool authorization is refused instead of ignored', async () => {
    waiting(ME)
    const result = await nuphosAsk(
      {
        ...answer,
        request_id: 'w1',
        prompt: 'approve',
        expected_version: 'version-1',
      },
      ctx,
    )

    expect(result.isError).toBe(true)
    const message = result.content[0]?.type === 'text' ? result.content[0].text : ''

    expect(message).toContain('expected_version')
    expect(message).toContain('tool approval')
    expect(runtimeRequests.records.get('s1:w1')?.decision).toBeNull()
    expect(answered).toEqual([])
    expect(events).toEqual([])
  })

  test("a participant cannot decide the owner's tool call: it is not theirs to approve", async () => {
    stored = session('owner')
    participant = true
    waiting('owner')
    await nuphosAsk({ ...answer, request_id: 'w1', prompt: 'approve' }, ctx)

    expect(runtimeRequests.records.get('s1:w1')?.decision).toBeNull()
  })
})

// Through the tool registry, as `/mcp` calls it.
const ask = (args: Record<string, unknown>, caller: McpCallContext) =>
  toolsForContext(caller).nuphos_ask!(args)

describe('nuphos_ask request_id from an agent token', () => {
  const agentToken = {
    userId: ME,
    principal: signIn(ME, { kind: 'agent' }),
    cliToken: { principal: { id: 'k1', kind: 'agent', name: 'Deploy' }, token: 'nup_agent' },
  } as never

  test('it cannot approve its person’s tool call', async () => {
    runtimeRequests.records.set('s1:w1', {
      wait: {
        waitId: 'w1',
        userId: ME,
        sessionId: 's1',
        kind: 'agent-permission',
        ref: 'call-1',
        createdAt: 1,
      },
      decision: null,
    })
    const result = await ask({ ...answer, request_id: 'w1', prompt: 'approve' }, agentToken)

    expect(result.isError).toBe(true)
    expect(runtimeRequests.records.get('s1:w1')?.decision).toBeNull()
    expect(events).toEqual([])
  })

  test('it cannot answer its person’s question', async () => {
    const result = await ask(answer, agentToken)

    expect(result.isError).toBe(true)
    expect(answered).toEqual([])
    expect(runs).toEqual([])
  })

  test('a Bot token’s answer is given as the Bot, not as its owner', async () => {
    bots.bot = { sessionId: 'bot', userId: ME, teamId: 't1', avatar: 'x' } as AgentConversation
    stored = {
      ...session(),
      parentSessionId: 'bot',
      inputRequests: [{ id: 'q1', category: 'preference' }] as never,
    }
    await ask(answer, {
      userId: ME,
      principal: signIn(ME, { kind: 'agent' }),
      cliToken: {
        principal: { id: 'k2', kind: 'agent', name: 'Scribe', botSessionId: 'bot' },
        token: 'nup_bot',
      },
    } as never)

    expect(answeredAs).toEqual(['agent'])
  })

  test('it still sends its own prompts', async () => {
    await ask({ prompt: 'Go.', team_id: 't1', session_id: 's1', wait: false }, agentToken)

    expect(runs).toHaveLength(1)
    expect(answered).toEqual([])
    finishRun()
  })

  test('a personal token answers as its person does', async () => {
    const personal = {
      userId: ME,
      principal: signIn(ME, { kind: 'personal' }),
      cliToken: { principal: { id: 'k2', kind: 'personal', name: 'Laptop' }, token: 'nup_me' },
    } as never

    expect(body(await ask(answer, personal))).toMatchObject({ status: 'running' })
    expect(answered).toEqual([{ requestId: 'q1', answer: { text: 'eu' }, actor: ME }])
  })
})

describe('nuphos_ask starting a session from an agent token', () => {
  const agentToken = {
    userId: ME,
    principal: signIn(ME, { kind: 'agent' }),
    cliToken: { principal: { id: 'k1', kind: 'agent', name: 'Deploy' }, token: 'nup_agent' },
  } as never

  test('it starts one without Full Access, which stays its person’s', async () => {
    for (const args of [{}, { full_access: false }]) {
      steps = []
      const { result, id } = await startNew(args, agentToken)

      expect(body(result).status).toBe('running')
      expect(steps).toEqual([`mode ${String(id)} ${ME} false`, `run ${String(id)}`])
    }
    expect(events).toEqual([])
  })

  test('its first turn is marked as an agent’s, for the connections it starts with', async () => {
    await startNew({}, agentToken)

    expect(runs.at(-1)).toMatchObject({ byAgent: true })
  })

  test('it cannot start one with Full Access', async () => {
    const { result } = await startNew({ full_access: true }, agentToken)

    expect(result.isError).toBe(true)
    expect(steps).toEqual([])
    expect(runs).toEqual([])
    expect(events).toEqual([])
  })

  test('a personal token starts it with Full Access, as its person does', async () => {
    const personal = {
      userId: ME,
      principal: signIn(ME, { kind: 'personal' }),
      cliToken: { principal: { id: 'k2', kind: 'personal', name: 'Laptop' }, token: 'nup_me' },
    } as never
    const { id } = await startNew({}, personal)

    expect(steps).toEqual([`mode ${String(id)} ${ME} true`, `run ${String(id)}`])
    expect(runs.at(-1)).not.toHaveProperty('byAgent')
  })
})

describe('nuphos_ask from a token bound to a Bot', () => {
  const botToken = {
    userId: ME,
    principal: signIn(ME, { kind: 'agent', botSessionId: 'bot-1' }),
    cliToken: {
      principal: { id: 'k3', kind: 'agent', name: 'Bot', teamId: 't1', botSessionId: 'bot-1' },
      token: 'nup_bot',
    },
  } as never
  const fixed = 'A Bot token starts Tasks on its Bot’s own agent and mode, with no webhook.'

  beforeEach(() => {
    bots = { 'bot-1': { ...session(), sessionId: 'bot-1', avatar: 'cat' } as AgentConversation }
  })

  test('full_access, true or false, is refused before anything starts', async () => {
    for (const fullAccess of [true, false]) {
      const result = await ask(
        { prompt: 'Go.', team_id: 't1', wait: false, full_access: fullAccess },
        botToken,
      )

      expect(result).toMatchObject({ isError: true, content: [{ text: fixed }] })
    }
    expect([steps, runs, events]).toEqual([[], [], []])
  })

  test('without it, a new Task starts under the Bot, in the Bot’s own mode', async () => {
    const { result, id } = await startNew({}, botToken)

    expect(body(result).status).toBe('running')
    expect(runs[0]).toMatchObject({ parentSessionId: 'bot-1' })
    expect(steps).toEqual([`run ${String(id)}`])
    expect(events).toEqual([])
  })

  test('a message to one of the Bot’s Tasks leaves its mode alone', async () => {
    stored = { ...session(), parentSessionId: 'bot-1' } as AgentConversation
    const refused = await ask(
      { prompt: 'Go.', team_id: 't1', session_id: 's1', full_access: true },
      botToken,
    )

    expect(refused).toMatchObject({ isError: true, content: [{ text: fixed }] })
    await ask({ prompt: 'Go.', team_id: 't1', session_id: 's1', wait: false }, botToken)
    expect(steps).toEqual(['run s1'])
    finishRun()
  })
})

describe('nuphos_ask with no agent, model or effort', () => {
  const recent = (over: Partial<AgentConversation> = {}) =>
    ({
      sessionId: 'recent',
      userId: ME,
      teamId: 't1',
      runtimeId: 'r1',
      initialSessionConfig: { model: 'gpt-5-mini', effort: 'high' },
      ...over,
    }) as AgentConversation

  test("starts on the agent, model and effort of the caller's last standalone Task", async () => {
    last = recent()
    await startNew({})

    expect(runs[0]).toMatchObject({
      runtimeId: 'r1',
      initialSessionConfig: { model: 'gpt-5-mini', effort: 'high' },
    })
    // Only the caller's own standalone Tasks in this team, newest first.
    expect(lastQuery).toMatchObject({
      userId: ME,
      teamId: 't1',
      parentSessionId: { $exists: false },
    })
  })

  test('naming any of them starts from that instead', async () => {
    last = recent()
    await startNew({ runtime_id: 'r1', model: 'gpt-5' })

    expect(runs[0]?.initialSessionConfig).toEqual({ model: 'gpt-5' })
  })

  test('a model no longer offered keeps the agent on its defaults; an agent gone, the default agent', async () => {
    last = recent({ initialSessionConfig: { model: 'gpt-4' } })
    await startNew({})
    expect(runs[0]).toMatchObject({ runtimeId: 'r1' })
    expect(runs[0]?.initialSessionConfig).toBeUndefined()

    runs = []
    last = recent({ runtimeId: 'gone' })
    await startNew({})
    expect(runs[0]?.runtimeId).toBeUndefined()
  })

  test('with no Task yet, the default agent', async () => {
    await startNew({})

    expect(runs[0]?.runtimeId).toBeUndefined()
  })
})

describe('nuphos_ask parent_session_id', () => {
  const bot = (over: Partial<AgentConversation> = {}) =>
    ({
      sessionId: 'bot-1',
      userId: ME,
      teamId: 't1',
      avatar: 'cat',
      runtimeId: 'r1',
      initialSessionConfig: { model: 'gpt-5-mini', effort: 'high' },
      ...over,
    }) as AgentConversation

  test("a new session starts as the Bot's Task, on its agent, model and effort", async () => {
    bots = { 'bot-1': bot() }
    const { result } = await startNew({ parent_session_id: 'bot-1' })

    expect(body(result).status).toBe('running')
    expect(runs[0]).toMatchObject({
      parentSessionId: 'bot-1',
      runtimeId: 'r1',
      initialSessionConfig: { model: 'gpt-5-mini', effort: 'high' },
    })
    // Its mode is the Bot's, so none of its own is set.
    expect(steps.filter((step) => step.startsWith('mode'))).toEqual([])
  })

  test("its own runtime_id and model win over the Bot's", async () => {
    bots = { 'bot-1': bot() }
    await startNew({ parent_session_id: 'bot-1', runtime_id: 'r1', model: 'gpt-5' })

    expect(runs[0]).toMatchObject({
      parentSessionId: 'bot-1',
      initialSessionConfig: { model: 'gpt-5' },
    })
  })

  test("a model the Bot's agent no longer offers leaves the Task on the agent's defaults", async () => {
    bots = { 'bot-1': bot({ initialSessionConfig: { model: 'gpt-4' } }) }
    await startNew({ parent_session_id: 'bot-1' })

    expect(runs[0]).toMatchObject({ parentSessionId: 'bot-1', runtimeId: 'r1' })
    expect(runs[0]?.initialSessionConfig).toBeUndefined()
  })

  test("only the caller's own Bot in the team, and never with full_access", async () => {
    bots = {
      theirs: bot({ sessionId: 'theirs', userId: 'owner' }),
      task: bot({ sessionId: 'task', avatar: undefined }),
      elsewhere: bot({ sessionId: 'elsewhere', teamId: 't2' }),
      'bot-1': bot(),
    }
    stored = null
    for (const id of ['theirs', 'task', 'elsewhere', 'missing']) {
      const result = await nuphosAsk({ prompt: 'Go.', team_id: 't1', parent_session_id: id }, ctx)

      expect(result.content[0]).toMatchObject({
        text: expect.stringContaining('must be one of your Bots'),
      })
    }
    const mode = await nuphosAsk(
      { prompt: 'Go.', team_id: 't1', parent_session_id: 'bot-1', full_access: true },
      ctx,
    )

    expect(mode.content[0]).toMatchObject({
      text: expect.stringContaining('Change Full Access on the Bot'),
    })
    expect(runs).toEqual([])
  })
})

describe('nuphos_ask the runtime refuses for now', () => {
  // #4302: admission refused a second ask 300 ms after the first turn ended, and the ask was lost.
  test('the message waits in the session queue, which sends it again', async () => {
    refuseRun = new AppError(409, 'runtime_not_accepting_message', 'Loading the session…')

    const sent = body(
      await nuphosAsk({ prompt: 'Next.', team_id: 't1', session_id: 's1', wait: false }, ctx),
    )

    expect(sent).toMatchObject({ status: 'running', session_id: 's1' })
    // The turn leaves the refusal unrecorded, for the queue to send again.
    expect(runs[0]).toMatchObject({ clientResendsRefusal: true })
    await Bun.sleep(0)
    expect(requeued).toHaveLength(1)
    expect(requeued[0]?.carried).toEqual([])
    expect(requeued[0]?.queued).toMatchObject({
      renderedText: 'Next.',
      source: 'mcp',
      actorUserId: ME,
    })
    // The message the turn saved, so sending it again does not save it twice.
    const saved = runs[0]?.messages as { id: string }[]

    expect(requeued[0]?.queued?.id).toBe(saved.at(-1)?.id)
  })

  test('the messages the turn carried keep their place ahead of the caller’s', async () => {
    refuseRun = new AppError(409, 'runtime_not_accepting_message', 'Loading the session…')
    carried = [
      { id: 'm1', renderedText: 'First.' },
      { id: 'm2', renderedText: 'Second.' },
    ] as never

    await nuphosAsk({ prompt: 'Next.', team_id: 't1', session_id: 's1', wait: false }, ctx)
    await Bun.sleep(0)

    expect(requeued[0]?.queued).toMatchObject({ id: 'm1' })
    expect(requeued[0]?.carried.map((message) => message.renderedText)).toEqual([
      'Second.',
      'Next.',
    ])
    // Still the caller's message, as the run would have recorded it.
    expect(requeued[0]?.carried[1]?.metadata).toMatchObject({ sender: { id: ME } })
  })

  test('a caller who waits hears the prompt is queued, not that it failed', async () => {
    refuseRun = new AppError(409, 'runtime_not_accepting_message', 'Loading the session…')

    const result = body(await nuphosAsk({ prompt: 'Next.', team_id: 't1', session_id: 's1' }, ctx))

    expect(result).toMatchObject({ status: 'running', session_id: 's1' })
    expect(requeued).toHaveLength(1)
  })

  test('one that cannot be queued again fails the next check, and nothing is lost unsaid', async () => {
    refuseRun = new AppError(409, 'runtime_not_accepting_message', 'Loading the session…')
    queueDown = true
    carried = [buildPendingUserMessage({ renderedText: 'Earlier.', source: 'agent.resource' })]

    await nuphosAsk({ prompt: 'Next.', team_id: 't1', session_id: 's1', wait: false }, ctx)
    await Bun.sleep(20)
    const check = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(check).toMatchObject({ status: 'failed', error: { code: 'turn_interrupted' } })
    expect(check.error.message).toContain('could not be kept waiting')
    expect(kept.flatMap((message) => message.parts.map((part) => part.text))).toEqual([
      'Earlier.',
      'The message above was not sent: it could not be kept waiting.',
      'Next.',
      undefined,
    ])
  })

  test('another failure is not requeued', async () => {
    refuseRun = new AppError(500, 'boom', 'Broken.')

    expect(
      body(await nuphosAsk({ prompt: 'Next.', team_id: 't1', session_id: 's1' }, ctx)),
    ).toMatchObject({
      status: 'failed',
    })
    expect(requeued).toEqual([])
  })
})

describe('nuphos_ask in an end-to-end encrypted team', () => {
  test('takes no message that was not sealed', async () => {
    const teamId = new ObjectId().toHexString()

    stored = null
    const pending = nuphosAsk({ prompt: 'Fix the importer', team_id: teamId }, ctx)

    // A turn that does start is let finish, so the failure shows what started.
    await Bun.sleep(50)
    finishRun()
    const result = await pending

    expect(result.isError).toBe(true)
    expect(claims).toEqual([])
    expect(runs).toEqual([])
  })
})
