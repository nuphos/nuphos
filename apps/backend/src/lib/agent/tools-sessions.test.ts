import { expect, test } from 'bun:test'

import { config } from '@/config'
import { agentRuns } from '@/lib/agent/run-admission'
import { byCodeUnit } from '@/lib/agent/sort-order'
import { AppError } from '@/lib/errors'
import { useBotFaces } from '@/lib/test/doubles/bot-faces'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import { threadRuntimes } from './thread-runtime'
import { createSessionTools } from './tools-sessions'
import { fenceUntrusted } from './untrusted-content'

import type * as dbActual from './db'
import type { AgentRun } from '@/routes/agent/types'

test('exposes the past-conversation tools in a team', () => {
  expect(Object.keys(createSessionTools('u', 'c', 'team')).sort(byCodeUnit)).toEqual([
    'create_bot',
    'list_recent_conversations',
    'list_tasks',
    'read_conversation',
    'rename_conversation',
    'report_task',
    'update_self',
  ])
})

test('report_task has no working status: routine progress would wake the parent for nothing', () => {
  const tools = createSessionTools('u', 'c', 'team') as Record<
    string,
    { inputSchema: { safeParse: (input: unknown) => { success: boolean } } }
  >
  const report = (status: string) =>
    tools.report_task!.inputSchema.safeParse({ label: 'x', report_id: 'r', status, summary: 's' })

  expect(report('ready').success).toBe(true)
  expect(report('working').success).toBe(false)
})

test('report_task takes an optional JSON object as data, up to 8 KB', () => {
  const tools = createSessionTools('u', 'c', 'team') as Record<
    string,
    { inputSchema: { safeParse: (input: unknown) => { success: boolean } } }
  >
  const report = (data: unknown) =>
    tools.report_task!.inputSchema.safeParse({
      label: 'x',
      report_id: 'r',
      status: 'done',
      summary: 's',
      data,
    }).success

  expect(report({ pr_url: 'https://example.com/pull/1', ci: 'passed' })).toBe(true)
  expect(report(['not', 'an', 'object'])).toBe(false)
  expect(report({ log: 'x'.repeat(8192) })).toBe(false)
})

test('offers nothing outside a team scope', () => {
  expect(createSessionTools('u', 'c', null)).toEqual({})
})

let runningLastAssistantAt: Date | null = null
const diagnostics = [{ message_index: 7, outcome: 'interrupted', reason: 'timeout' }]
// Longer than any clipped tool input, so only the stored value can carry it whole.
const botInstructions = 'You watch the deploys. '.repeat(400)
const groupInstructions = `e2e1.1.${'A'.repeat(59)}`

let listOptions: unknown
const selfUpdates: unknown[] = []
const shells: Record<string, unknown>[] = []
// Full-access grants a new Bot starts with: `${userId}:${conversationId}` → bypass.
const bypass = new Map<string, unknown>()
// The calling conversation's own permission mode.
let callerBypass = true
let instructionsSaved = true
// What the calling conversation may use.
const callerAccess = {
  awsRoleIds: ['caller-role'],
  deviceIds: [],
  updatedAt: new Date(),
  updatedBy: 'u',
}

// The owner's default agent, which a Bot is stored on before its first turn.
useConversationChatRoute({
  resolveNewConversationRuntime: async () => ({
    agentRuntime: 'codex',
    runtimeId: 'rt_box',
    runtimeLabel: 'Box',
  }),
})

// The agents that person sees: their own Mac, one signed out, and a teammate's.
const onComputer = (
  id: string,
  label: string,
  local: { signedIn: boolean; online?: boolean; shared?: object },
) => ({ id, label, provider: 'claude-code', kind: 'local', status: 'active', local }) as never

useRuntimeCatalog({
  listRuntimeInstances: async (teamId, userId) =>
    teamId === 'team' && userId === 'u'
      ? [
          onComputer('rt_mac', 'Claude Code in Mac mini', { signedIn: true, online: true }),
          onComputer('rt_asleep', 'Claude Code in iMac', { signedIn: true, online: false }),
          onComputer('rt_out', 'Claude Code in Old Mac', { signedIn: false }),
          onComputer('rt_theirs', 'Claude Code in Their Mac', { signedIn: true, shared: {} }),
        ]
      : [],
})

useDb({
  db: () => ({
    collection: () => ({
      findOne: (filter: { conversationId: string; userId: string }) =>
        Promise.resolve(
          filter.conversationId === 'c' && filter.userId === 'u'
            ? { bypass: callerBypass }
            : { bypass: bypass.get(`${filter.userId}:${filter.conversationId}`) },
        ),
      updateOne: (
        filter: { conversationId: string; userId: string },
        update: { $setOnInsert?: { bypass?: unknown } },
      ) => {
        bypass.set(`${filter.userId}:${filter.conversationId}`, update.$setOnInsert?.bypass)

        return Promise.resolve()
      },
    }),
  }),
})

let currentTitle = 'fix the deploy'
let userRenamed = false
const named: string[] = []

useIdentity({
  getTeamMembership: async () => ({ role: 'EDITOR' }) as never,
})

useAgentDb({
  credentialSourceOf: async (sessionId) =>
    sessionId === 'c' ? { sessionId, userId: 'u', credentialAccess: callerAccess } : null,
  getConversations: async (viewer, options) => {
    expect(viewer).toBe('u')
    listOptions = options

    return {
      conversations: [
        {
          sessionId: 'child',
          userId: 'u',
          parentSessionId: 'c',
          title: 'Sub-agent',
          createdAt: new Date(0),
          lastActiveAt: new Date(0),
          messageCount: 2,
        } as Awaited<ReturnType<typeof dbActual.getConversations>>['conversations'][number],
      ],
      nextCursor: null,
      hasMore: false,
    }
  },
  getConversation: async (sessionId) =>
    ({ avatar: sessionId === 'c' ? '30-christmas-napoleon' : '07-ada' }) as Awaited<
      ReturnType<typeof dbActual.getConversation>
    >,
  updateBotSelf: async (sessionId, userId, teamId, update) => {
    selfUpdates.push(update)
    if (update.instructions === 'Too long with the section.')
      throw new AppError(400, 'invalid_request', '8001 characters, 1 over the 8000 limit')

    return (
      (sessionId === 'c' ||
        (instructionsSaved && shells.some((shell) => shell.sessionId === sessionId))) &&
      userId === 'u' &&
      teamId === 'team' &&
      update
    )
  },
  upsertConversationShell: async (data) => {
    shells.push(data)

    return { isNew: true }
  },
  renameConversation: async (sessionId, userId, teamId, title) =>
    sessionId === 'c' && userId === 'u' && teamId === 'team' && title === 'Incident review',
  // The current task, still named after its first message unless a test renames it.
  getConversationBySessionId: async (sessionId) =>
    sessionId === 'c'
      ? ({
          sessionId,
          userId: 'u',
          teamId: 'team',
          title: currentTitle,
          firstMessage: 'fix the deploy',
          titleManuallySet: false,
        } as never)
      : null,
  updateConversationTitle: async (sessionId, userId, _teamId, title) => {
    named.push(title)

    return sessionId === 'c' && userId === 'u' && !userRenamed
  },
  getConversationTranscriptForAgent: async (viewer, options) => {
    expect(viewer).toBe('u')
    if (options.sessionId === 'running') {
      return {
        conversation: {
          sessionId: 'running',
          userId: 'owner',
          title: 'Running turn',
          createdAt: new Date(0),
          messageCount: 32,
        },
        lines: ['#31 user: deploy it'],
        turnDiagnostics: [],
        nextIndex: null,
        lastAssistantAt: runningLastAssistantAt,
      }
    }
    expect(options).toMatchObject({ teamId: 'team', fromIndex: 7, limit: 1 })
    expect(['other', 'own', 'group']).toContain(options.sessionId)

    return {
      conversation: {
        sessionId: 'other',
        userId: options.sessionId === 'own' ? 'u' : 'owner',
        title: 'Long turn',
        createdAt: new Date(0),
        messageCount: 9,
        instructions: options.sessionId === 'group' ? groupInstructions : botInstructions,
        kind: options.sessionId === 'group' ? 'channel' : 'chat',
      },
      lines: ['#7 assistant: … [truncated]'],
      turnDiagnostics: diagnostics,
      nextIndex: 8,
      lastAssistantAt: null,
    }
  },
})

test("list_recent_conversations children:true lists this conversation's own sub-agents", async () => {
  const tool = createSessionTools('u', 'c', 'team').list_recent_conversations!
  const result = await tool.execute!(
    { label: 'List sub-agents', children: true, scope: 'team' },
    { toolCallId: 'list', messages: [] },
  )

  // Owner-scoped even when team scope is asked for: never another user's threads.
  expect(listOptions).toMatchObject({ teamId: 'team', scope: 'mine', parentSessionId: 'c' })
  expect(result).toMatchObject({
    conversations: [{ session_id: 'child', parent_session_id: 'c' }],
  })
})

test('list_recent_conversations bots:true lists only Bots in the caller scope', async () => {
  const tool = createSessionTools('u', 'c', 'team').list_recent_conversations!

  await tool.execute!({ label: 'List Bots', bots: true }, { toolCallId: 'bots', messages: [] })

  expect(listOptions).toMatchObject({ teamId: 'team', scope: 'mine', bots: true })
})

test('read_conversation returns termination records outside the clipped transcript', async () => {
  const tool = createSessionTools('u', 'c', 'team').read_conversation!
  const result = await tool.execute!(
    { label: 'Read turn', session_id: 'other', from_index: 7, limit: 1 },
    { toolCallId: 'read', messages: [] },
  )

  expect(result).toMatchObject({ turn_diagnostics: diagnostics, next_index: 8 })
})

test("read_conversation returns a Bot's full instructions, not the clipped update_self call", async () => {
  const tool = createSessionTools('u', 'c', 'team').read_conversation!
  const result = await tool.execute!(
    { label: 'Read Bot', session_id: 'own', from_index: 7, limit: 1 },
    { toolCallId: 'read', messages: [] },
  )

  expect(result).toMatchObject({ instructions: botInstructions })
  expect(result).not.toHaveProperty('sharedInstructions')
})

test("read_conversation returns a teammate's Bot instructions as shared text", async () => {
  const tool = createSessionTools('u', 'c', 'team').read_conversation!
  const result = await tool.execute!(
    { label: 'Read Bot', session_id: 'other', from_index: 7, limit: 1 },
    { toolCallId: 'read', messages: [] },
  )

  expect(result).toMatchObject({
    sharedInstructions: fenceUntrusted('channel-setup', botInstructions, ''),
  })
  expect(result).not.toHaveProperty('instructions')
})

test("read_conversation returns a group's shared instructions the way channel_read does", async () => {
  const tool = createSessionTools('u', 'c', 'team').read_conversation!
  const result = await tool.execute!(
    { label: 'Read group', session_id: 'group', from_index: 7, limit: 1 },
    { toolCallId: 'read', messages: [] },
  )

  expect(result).toMatchObject({
    sharedInstructions: fenceUntrusted(
      'channel-setup',
      `sealed-for:other:${groupInstructions}`,
      '',
    ),
  })
  expect(result).not.toHaveProperty('instructions')
})

function frame(event: Record<string, unknown>) {
  return `data: ${JSON.stringify(event)}\n\n`
}

test('read_conversation ends with the turn still running', async () => {
  const run = {
    key: 'owner:s1',
    streamId: 's1',
    sessionId: 'running',
    userId: 'owner',
    done: false,
    createdAt: Date.parse('2026-10-13T08:00:00Z'),
    lastFrameAt: Date.parse('2026-10-13T08:20:00Z'),
    frames: [
      frame({ type: 'text-delta', delta: 'Checking the cluster.' }),
      frame({ type: 'tool-input-available', toolCallId: 't1', toolName: 'Bash', input: {} }),
    ],
  } as unknown as AgentRun

  agentRuns.set(run.key, run)
  try {
    const tool = createSessionTools('u', 'c', 'team').read_conversation!
    const result = (await tool.execute!(
      { label: 'Read', session_id: 'running' },
      { toolCallId: 'read', messages: [] },
    )) as { transcript: string; in_progress: unknown }

    expect(result.in_progress).toEqual({
      index: 32,
      started_at: '2026-10-13T08:00:00.000Z',
      last_update_at: '2026-10-13T08:20:00.000Z',
    })
    expect(result.transcript).toBe(
      '#31 user: deploy it\n#32 assistant (in progress, started 2026-10-13T08:00:00.000Z, last update 2026-10-13T08:20:00.000Z): Checking the cluster.\n[tool: Bash]',
    )

    // Stored, but the run has not said so yet.
    runningLastAssistantAt = new Date('2026-10-13T08:20:01Z')
    const persisted = (await tool.execute!(
      { label: 'Read', session_id: 'running' },
      { toolCallId: 'read', messages: [] },
    )) as { transcript: string }

    expect(persisted).not.toHaveProperty('in_progress')
    runningLastAssistantAt = null

    run.frames.push(frame({ type: 'atlas-transcript-tail', messages: [] }))
    const settled = (await tool.execute!(
      { label: 'Read', session_id: 'running' },
      { toolCallId: 'read', messages: [] },
    )) as { transcript: string }

    expect(settled).not.toHaveProperty('in_progress')
    expect(settled.transcript).toBe('#31 user: deploy it')
  } finally {
    agentRuns.delete(run.key)
  }
})

test('rename_conversation renames the current conversation by default', async () => {
  const tool = createSessionTools('u', 'c', 'team').rename_conversation!
  const result = await tool.execute!(
    { label: 'Rename', title: 'Incident review' },
    { toolCallId: 'rename', messages: [] },
  )

  expect(result).toEqual({ session_id: 'c', title: 'Incident review' })
})

test('naming a task sets its title only while it still has its first message for a name', async () => {
  const tool = createSessionTools('u', 'c', 'team').rename_conversation!
  const name = () =>
    tool.execute!(
      { label: 'Name', title: 'Deploy fix', only_if_unnamed: true },
      { toolCallId: 'name', messages: [] },
    )

  currentTitle = 'fix the deploy'
  expect(await name()).toEqual({ session_id: 'c', title: 'Deploy fix' })
  // The user renamed it while the turn ran: their name stays.
  userRenamed = true
  expect(await name()).toHaveProperty('kept')
  userRenamed = false
  // Named already, by the agent or anyone: not renamed again.
  named.length = 0
  currentTitle = 'Deploy fix'
  expect(await name()).toHaveProperty('kept')
  expect(named).toEqual([])
})

test('rename_conversation reports a conversation it cannot rename', async () => {
  const tool = createSessionTools('u', 'c', 'team').rename_conversation!
  const result = await tool.execute!(
    { label: 'Rename', title: 'Incident review', session_id: 'teammate-chat' },
    { toolCallId: 'rename', messages: [] },
  )

  expect(result).toHaveProperty('error')
})

test('update_self changes only the fields it is given, on the current conversation', async () => {
  const tool = createSessionTools('u', 'c', 'team').update_self!
  const result = await tool.execute!(
    { label: 'Name myself', name: 'Release Helper', avatar: '07-ada' },
    { toolCallId: 'self', messages: [] },
  )

  expect(result).toEqual({ updated: ['title', 'avatar'] })
  expect(selfUpdates.at(-1)).toEqual({ title: 'Release Helper', avatar: '07-ada' })
})

// A face the team has not been given.
useBotFaces({
  faceUnavailable: async (_team, name) => name === '30-christmas-napoleon',
  pickableFaces: async () => ['05-rembrandt', '07-ada'],
})

test('update_self keeps a limited face the Bot already wears, and refuses it to the others', async () => {
  const self = { label: 'Face', avatar: '30-christmas-napoleon' } as const
  const kept = await createSessionTools('u', 'c', 'team').update_self!.execute!(self, {
    toolCallId: 'self',
    messages: [],
  })
  const refused = await createSessionTools('u', 'c2', 'team').update_self!.execute!(self, {
    toolCallId: 'self',
    messages: [],
  })

  expect(kept).toEqual({ updated: ['avatar'] })
  // The refusal names the faces the team can pick, so the agent can choose again.
  expect(refused).toEqual({
    error: expect.any(String),
    available_faces: ['05-rembrandt', '07-ada'],
  })
})

test('update_self refuses an empty change and a conversation that is not a Bot', async () => {
  const empty = await createSessionTools('u', 'c', 'team').update_self!.execute!(
    { label: 'Nothing' },
    { toolCallId: 'self', messages: [] },
  )
  const task = await createSessionTools('u', 'a-task', 'team').update_self!.execute!(
    { label: 'Instructions', instructions: 'Be brief.' },
    { toolCallId: 'self', messages: [] },
  )

  expect(empty).toHaveProperty('error')
  expect(task).toHaveProperty('error')
})

test('create_bot makes a Bot owned by the person the agent works for, as "+ New Bot" does', async () => {
  const result = (await createSessionTools('u', 'c', 'team').create_bot!.execute!(
    { label: 'New Bot', name: 'Release Helper', avatar: '07-ada', instructions: 'Watch releases.' },
    { toolCallId: 'bot', messages: [] },
  )) as { session_id: string; [field: string]: unknown }
  const shell = shells.at(-1)

  // The person's own 1:1 Bot, on their default agent, never nested under the caller.
  expect(shell).toEqual({
    sessionId: result.session_id,
    userId: 'u',
    teamId: 'team',
    title: 'Release Helper',
    firstMessage: '',
    // What its maker may use, never more: not everything its owner may, as "+" gives.
    credentialAccess: callerAccess,
    bot: {
      // Private unless the agent is asked to make it public (#5683).
      avatar: '07-ada',
      // The record says which conversation's agent made it.
      change: {
        kind: 'bot_changed',
        at: expect.any(Date),
        actorId: 'u',
        via: 'create_bot',
        sessionId: 'c',
        avatar: '07-ada',
      },
    },
    agentRuntime: 'codex',
    runtimeId: 'rt_box',
    runtimeLabel: 'Box',
  })
  expect(result).toEqual({
    session_id: result.session_id,
    name: 'Release Helper',
    avatar: '07-ada',
    public: false,
    runtime: 'Box',
    full_access: true,
    _links: { web: `/teams/team/agent/${result.session_id}` },
  })
  // A caller in full access makes a Bot in full access.
  expect(bypass.get(`u:${result.session_id}`)).toBe(true)
  expect(selfUpdates.at(-1)).toEqual({ instructions: 'Watch releases.' })
})

test('create_bot puts the Bot on the agent it was asked for, and says where it runs', async () => {
  const result = (await createSessionTools('u', 'c', 'team').create_bot!.execute!(
    { label: 'New Bot', name: 'Editor', runtimeId: 'rt_mac' },
    { toolCallId: 'bot', messages: [] },
  )) as { runtime: string }

  expect(result.runtime).toBe('Claude Code in Mac mini')
  expect(result).not.toHaveProperty('offline')
  expect(shells.at(-1)).toMatchObject({
    title: 'Editor',
    agentRuntime: 'claude-code',
    runtimeId: 'rt_mac',
    runtimeLabel: 'Claude Code in Mac mini',
    credentialAccess: callerAccess,
  })
})

test('create_bot says when the computer it was asked for is offline', async () => {
  const result = await createSessionTools('u', 'c', 'team').create_bot!.execute!(
    { label: 'New Bot', name: 'Renderer', runtimeId: 'rt_asleep' },
    { toolCallId: 'bot', messages: [] },
  )

  expect(result).toMatchObject({
    runtime: 'Claude Code in iMac',
    offline: expect.stringContaining('offline now'),
  })
  expect(shells.at(-1)).toMatchObject({ title: 'Renderer', runtimeId: 'rt_asleep' })
})

test('a signed-out agent is listed only for the conversation that runs on it', async () => {
  const listed = async (current?: string) =>
    (await threadRuntimes({ teamId: 'team', userId: 'u' }, current)).runtimes
      .filter(({ runtimeId }) => ['rt_mac', 'rt_out'].includes(runtimeId))
      .map(({ runtimeId, ready }) => [runtimeId, ready])

  expect(await listed()).toEqual([['rt_mac', true]])
  expect(await listed('rt_out')).toEqual([
    ['rt_mac', true],
    ['rt_out', false],
  ])
})

test('create_bot makes no Bot on an agent a thread could not run on', async () => {
  const made = shells.length

  for (const [runtimeId, why] of [
    ['rt_nowhere', 'No such agent'],
    ['rt_out', 'Signed out'],
    ['rt_theirs', "A teammate's computer"],
  ] as const)
    await expect(
      (async () =>
        createSessionTools('u', 'c', 'team').create_bot!.execute!(
          { label: 'New Bot', name: 'Editor', runtimeId },
          { toolCallId: 'bot', messages: [] },
        ))(),
    ).rejects.toThrow(why)

  expect(shells).toHaveLength(made)
})

test("create_bot makes nothing for a teammate in someone else's conversation", async () => {
  const made = shells.length

  await expect(
    createSessionTools('teammate', 'c', 'team').create_bot!.execute!(
      { label: 'New Bot', name: 'Helper' },
      { toolCallId: 'bot', messages: [] },
    ),
  ).rejects.toThrow('your own conversation')
  expect(shells).toHaveLength(made)
})

test('create_bot refuses a face the team cannot pick, naming the ones it can', async () => {
  const result = await createSessionTools('u', 'c', 'team').create_bot!.execute!(
    { label: 'New Bot', name: 'Helper', avatar: '30-christmas-napoleon' },
    { toolCallId: 'bot', messages: [] },
  )

  expect(result).toEqual({
    error: expect.any(String),
    available_faces: ['05-rembrandt', '07-ada'],
  })
})

test('create_bot picks a face when none is given and writes no empty instructions', async () => {
  const updates = selfUpdates.length
  const result = (await createSessionTools('u', 'c', 'team').create_bot!.execute!(
    { label: 'New Bot', name: 'Helper' },
    { toolCallId: 'bot', messages: [] },
  )) as { avatar: string }

  expect(result.avatar).toMatch(/^\d{2}-[a-z-]+$/)
  expect(selfUpdates).toHaveLength(updates)
})

test('create_bot gives a caller that needs approvals a Bot that needs them too', async () => {
  callerBypass = false
  try {
    const result = (await createSessionTools('u', 'c', 'team').create_bot!.execute!(
      { label: 'New Bot', name: 'Helper' },
      { toolCallId: 'bot', messages: [] },
    )) as { session_id: string; full_access: boolean }

    expect(result.full_access).toBe(false)
    expect(bypass.get(`u:${result.session_id}`)).toBe(false)
  } finally {
    callerBypass = true
  }
})

test('create_bot says so when the instructions were not saved', async () => {
  instructionsSaved = false
  try {
    const result = await createSessionTools('u', 'c', 'team').create_bot!.execute!(
      { label: 'New Bot', name: 'Helper', instructions: 'Watch releases.' },
      { toolCallId: 'bot', messages: [] },
    )

    expect(result).toHaveProperty('session_id')
    expect(result).toHaveProperty('error')
  } finally {
    instructionsSaved = true
  }
})

test('create_bot tells why the instructions were refused', async () => {
  const result = await createSessionTools('u', 'c', 'team').create_bot!.execute!(
    { label: 'New Bot', name: 'Helper', instructions: 'Too long with the section.' },
    { toolCallId: 'bot', messages: [] },
  )

  expect(result).toHaveProperty('session_id')
  expect(result).toHaveProperty(
    'error',
    'The Bot was created, but its instructions were not saved. 8001 characters, 1 over the 8000 limit',
  )
})

test('update_self tells the Bot why a rewrite that does not fit was refused (#8484)', async () => {
  const result = await createSessionTools('u', 'c', 'team').update_self!.execute!(
    { instructions: 'Too long with the section.', label: 'Rewrite' },
    { toolCallId: 't', messages: [] },
  )

  expect(result).toEqual({ error: '8001 characters, 1 over the 8000 limit' })
})

test('update_self explicitly completes onboarding with confirmed responsibilities', async () => {
  const result = await createSessionTools('u', 'c', 'team').update_self!.execute!(
    {
      label: 'Finish setup',
      instructions: 'Review releases for this project.',
      onboardingComplete: true,
    },
    { toolCallId: 'finish-setup', messages: [] },
  )

  expect(result).not.toHaveProperty('error')
  expect(selfUpdates.at(-1)).toMatchObject({
    instructions: 'Review releases for this project.',
    botOnboarding: 'completed',
  })
})

test('onboarding cannot complete without saving responsibilities', async () => {
  const result = await createSessionTools('u', 'c', 'team').update_self!.execute!(
    { label: 'Finish setup', onboardingComplete: true },
    { toolCallId: 'finish-setup', messages: [] },
  )

  expect(result).toHaveProperty('error')
})
