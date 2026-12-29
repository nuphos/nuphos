import { beforeEach, describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useFileTransferService } from '@/lib/test/doubles/file-transfer-service'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useRedis } from '@/lib/test/doubles/redis'
import { useFakeRuntimeRequests } from '@/lib/test/doubles/runtime-request-store'

import type * as dbActual from '@/lib/db'

useRedis({ redisEnabled: () => false, withRedis: async () => null })

const conversationUpdates: Record<string, unknown>[][] = []
// How many documents the next updates match: an open request, or none.
let matchedCount = 1
// The conversation findOne reads back.
let storedConversation: Record<string, unknown> | null = null
// Other conversations by sessionId, read back instead of storedConversation.
let otherConversations: Record<string, Record<string, unknown>> = {}
// The conversations find returns, and the query it was asked.
let foundConversations: Record<string, unknown>[] = []
let findQuery: Record<string, unknown> | undefined

useDb({
  db: (() => ({
    collection: () => ({
      updateOne: async (...args: Record<string, unknown>[]) => {
        conversationUpdates.push(args)

        return { matchedCount }
      },
      findOne: async (filter?: { sessionId?: string; bypass?: boolean }) => {
        // Nobody here switched on Full Access.
        if (filter?.bypass) return null

        return (filter?.sessionId && otherConversations[filter.sessionId]) || storedConversation
      },
      find: (query: Record<string, unknown>) => {
        findQuery = query

        const toArray = async () => foundConversations

        return { toArray, sort: () => ({ toArray }) }
      },
    }),
  })) as unknown as typeof dbActual.db,
})

const {
  listPendingPreviewWaits,
  registerPreviewWait,
  resetLocalPreviewWaits,
  resolvePreviewDecision,
} = await import('../decision-waiter')

useIdentity({ getTeamMembership: async () => ({ role: 'member' }) as never })

// The groups a question may show: a finished push, and one still uploading.
useFileTransferService({
  getTransferGroup: async (_scope, groupId) =>
    ({
      groupId,
      direction: 'download',
      status: groupId === 'g-uploading' ? 'pending' : 'ready',
    }) as never,
})

const { decisionToolModule: createDecisionToolModule } = await import('./decisions')
const { TOOL_PRESENTATION } = await import('../preview-tool-presentation')

const decisionToolModule = (options: Parameters<typeof createDecisionToolModule>[0]) =>
  createDecisionToolModule({ runStreamId: async () => undefined, ...options })
const { unansweredInstruction } = await import('./decision-specs')
const { awaitDecisionOnce } = await import('./decision-wait')
const { COMPUTER_CARDS } = await import('@/lib/agent/tools-skilled/decision-tools')
const { relatedQuestionsNote, siteAskedFor } = await import('@/lib/agent/db/pending-decision')

const ctx = { userId: 'u1', teamId: 't1', sessionId: 'conv-1', locale: 'zh-TW', localTools: true }

async function pendingWait() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const [wait] = await listPendingPreviewWaits(ctx.userId, ctx.sessionId)

    if (wait) return wait
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('no wait registered')
}

beforeEach(() => {
  resetLocalPreviewWaits()
  matchedCount = 1
  storedConversation = null
  foundConversations = []
  findQuery = undefined
})

describe('decision tool module', () => {
  test('advertises the classic decision and client-side tools under their own names', () => {
    const names = decisionToolModule({ publish: async () => {} }).definitions.map(
      (definition) => (definition as { name: string }).name,
    )

    expect(names).toEqual(
      expect.arrayContaining([
        'request_user_decision',
        'port_forward_start',
        'port_forward_stop',
        'port_forward_list',
      ]),
    )
    // local_exec is a real backend-executed tool now (see preview-tools/local-exec.ts),
    // not one of this module's client-tool decision waits.
    expect(names).not.toContain('local_exec')
    expect(names).not.toContain('propose_permission_grant')
    // Nothing polls: a wait lives and dies inside the call that opened it.
    expect(names).not.toContain('check_decision')
  })

  test('request_user_decision is never deferred behind Claude Code tool search', () => {
    const metas = Object.fromEntries(
      decisionToolModule({ publish: async () => {} }).definitions.map((definition) => {
        const { name, _meta } = definition as { name: string; _meta?: Record<string, unknown> }

        return [name, _meta?.['anthropic/alwaysLoad']]
      }),
    )

    expect(metas.request_user_decision).toBe(true)
    // Only the card: the other tools stay behind tool search.
    expect(metas.port_forward_start).toBeUndefined()
  })

  test('agents are offered a computer card, now that its live view ships', () => {
    const definition = decisionToolModule({ publish: async () => {} }).definitions.find(
      (tool) => (tool as { name: string }).name === 'request_user_decision',
    ) as { description: string; inputSchema: { properties: { category: { enum: string[] } } } }

    expect(COMPUTER_CARDS).toBe(true)
    expect(definition.inputSchema.properties.category.enum).toContain('computer')
    expect(definition.description).toContain('`computer`')
  })

  test('both decision tools tell the agent to break body lines with real line breaks', () => {
    const { definitions } = decisionToolModule({ publish: async () => {} })

    for (const name of ['request_user_decision', 'update_user_decision']) {
      const definition = definitions.find((tool) => (tool as { name: string }).name === name) as {
        inputSchema: { properties: { body: { description: string } } }
      }

      expect(definition.inputSchema.properties.body.description).toContain(
        'Break lines with real line breaks, never the two characters backslash and n.',
      )
    }
  })

  test("the gcp provider says in the schema that it is not the member's Google account", () => {
    const definition = decisionToolModule({ publish: async () => {} }).definitions.find(
      (tool) => (tool as { name: string }).name === 'request_user_decision',
    ) as { inputSchema: { properties: { providers: { items: unknown } } } }
    const items = JSON.stringify(definition.inputSchema.properties.providers.items)

    expect(items).toMatch(/"const":"gcp"[^}]*Never the member's own Google account/)
    expect(items).toContain('"aws"')
    expect(items).not.toMatch(/"enum":\[[^\]]*"gcp"/)
  })

  test("the member's own Gmail is asked for with credentials even before it is connected", () => {
    const { description } = decisionToolModule({ publish: async () => {} }).definitions.find(
      (tool) => (tool as { name: string }).name === 'request_user_decision',
    ) as { description: string }

    expect(description).toContain(
      "{provider: 'personal', id: 'gmail'}, whether or not they have connected it yet",
    )
    expect(description).toContain('`gcp` is a Google Cloud project, not their Google account')
  })

  test.skipIf(!COMPUTER_CARDS)(
    'a computer card needs a desktop to hand over, and opens no card without one',
    async () => {
      const tools = decisionToolModule({ publish: async () => undefined }).handlers(ctx)
      const result = await tools.request_user_decision!({
        label: 'Hand over the sign-in',
        category: 'computer',
        question: 'Sign in to the console',
        body: 'Type your password on the open page.',
      })

      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('no desktop to hand over')
      expect(
        conversationUpdates.flat().some((arg) => JSON.stringify(arg).includes('computer')),
      ).toBe(false)
    },
  )

  test('request_user_decision returns at once; the answer arrives as a new message', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers(ctx)
    const result = await tools.request_user_decision!({
      label: 'Ask which region',
      category: 'preference',
      question: '要部署到哪個 region？',
      body: 'us-east 離客戶近，ap-south 較便宜。',
      options: ['us-east', 'ap-south'],
    })

    expect(result.structuredContent).toMatchObject({
      status: 'awaiting_user_decision',
      question: '要部署到哪個 region？',
    })
    expect(frames.map((frame) => frame.type)).toEqual([
      'tool-input-available',
      'tool-output-available',
    ])
    // The card is the agent's own call, the step the transcript stores: these frames only
    // hand it the call's input and result, so no second card is drawn beside it.
    expect(frames[0]).toMatchObject({
      toolName: 'request_user_decision',
      [TOOL_PRESENTATION]: 'runtime',
    })
    expect(result._meta).toEqual({ [TOOL_PRESENTATION]: 'runtime' })
    // Kept on the conversation for the Inbox, under the request id the call's result names.
    expect(result.structuredContent).toMatchObject({ requestId: frames[0]!.toolCallId })
    expect(conversationUpdates.at(-1)).toEqual([
      { sessionId: 'conv-1', userId: 'u1' },
      {
        $push: {
          inputRequests: {
            $each: [
              {
                id: frames[0]!.toolCallId,
                category: 'preference',
                question: '要部署到哪個 region？',
                body: 'us-east 離客戶近，ap-south 較便宜。',
                options: ['us-east', 'ap-south'],
                askedAt: expect.any(Date),
                status: 'open',
              },
            ],
          },
        },
      },
    ])
    // The answer is the user's next message — nothing is parked on the waiter.
    expect(await listPendingPreviewWaits(ctx.userId, ctx.sessionId)).toEqual([])
  })

  test("a question is asked in the Bot's one chat with its owner, whatever woke the turn", async () => {
    const tools = decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx)
    const ask = () =>
      tools.request_user_decision!({
        label: 'Ask',
        category: 'approval',
        question: 'Ship it?',
        body: 'CI is green.',
      })
    const wokenBy = (sender: Record<string, string>, source: string) => {
      storedConversation = {
        metadata: { version: 1, sender, source, sentAt: '2026-11-12T00:00:00Z' },
      }
    }

    // The owner's chat with the Bot, and a team channel the Bot is also in.
    foundConversations = [
      { sessionId: 'chat-1', userId: 'u1' },
      { sessionId: 'team-chan', userId: 'u1', participantIds: ['u1', 'u2'] },
    ]
    // A post in a channel, a Slack channel, a person and a sub-agent's report: the question
    // and its answer go to the owner's chat, never to the channel that woke the turn.
    for (const [sender, source] of [
      [{ type: 'system', id: 'channel:team-chan', displayName: '#release' }, 'agent.resource'],
      [{ type: 'system', id: 'slack-channel:slack-1', displayName: '#shared' }, 'agent.resource'],
      [{ type: 'user', id: 'u1', displayName: 'Yuanlin' }, 'nuphos'],
      [{ type: 'agent', id: 'thread-1', displayName: 'Worker' }, 'agent.thread'],
    ] as const) {
      wokenBy(sender, source)
      await ask()
      expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
        $push: { inputRequests: { $each: [{ channelId: 'chat-1' }] } },
      })
    }
    expect(findQuery).toEqual({
      userId: 'u1',
      kind: 'channel',
      agentSessionIds: ['conv-1'],
      generalAccess: 'none',
      external: { $exists: false },
      archivedAt: { $exists: false },
    })
    // Two open chats: which one the owner reads is not known, so none is recorded.
    wokenBy({ type: 'system', id: 'channel:team-chan', displayName: '#release' }, 'agent.resource')
    foundConversations = [
      { sessionId: 'chat-1', userId: 'u1' },
      { sessionId: 'chat-2', userId: 'u1', participantIds: ['u1'] },
    ]
    await ask()
    expect(JSON.stringify(conversationUpdates.at(-1))).not.toContain('channelId')
    // No chat: a Task, answered where it was asked.
    foundConversations = []
    await ask()
    expect(JSON.stringify(conversationUpdates.at(-1))).not.toContain('channelId')
  })

  test("request_user_decision keeps a credential request's secretName for its secure card", async () => {
    await decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx)
      .request_user_decision!({
      label: 'Ask for the fixture key',
      category: 'credential',
      question: 'Paste the fixture key.',
      secretName: 'FIXTURE_KEY',
    })

    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: { inputRequests: { $each: [{ category: 'credential', secretName: 'FIXTURE_KEY' }] } },
    })
  })

  test('a credential card for manage_connector is recorded as one and answered with a handle', async () => {
    const ask = (extra: Record<string, unknown>) =>
      decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx).request_user_decision!(
        {
          label: 'Ask for the MCP token',
          category: 'credential',
          question: 'Paste the MCP server token.',
          secretName: 'MCP_TOKEN',
          ...extra,
        },
      )
    const result = await ask({ forConnector: true })

    expect((result.structuredContent as { instruction: string }).instruction).toContain(
      'nuphos-sealed:',
    )
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: { inputRequests: { $each: [{ secretName: 'MCP_TOKEN', forConnector: true }] } },
    })

    // A form's fields, or no flag, stay ordinary secret cards written to the runtime.
    for (const extra of [
      { forConnector: true, fields: [{ name: 'A', label: 'A' }], site: 'www.example.com' },
      {},
    ]) {
      await ask(extra)
      expect(JSON.stringify(conversationUpdates.at(-1))).not.toContain('forConnector')
    }
  })

  test("request_user_decision keeps a form's fields and site for its secure card", async () => {
    const fields = [
      { name: 'NATIONAL_ID', label: 'National ID number' },
      { name: 'BIRTH_DATE', label: 'Date of birth (YYYY-MM-DD)' },
    ]
    const result = await decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx)
      .request_user_decision!({
      label: 'Ask for the lookup details',
      category: 'credential',
      question: 'Looking up your appointment needs these details.',
      secretName: 'CLINIC_LOOKUP',
      fields,
      site: 'www.clinic.example',
    })
    const output = result.structuredContent as { fields?: unknown; instruction: string }

    expect(output.fields).toEqual(fields)
    expect(output.instruction).toContain('local_browser `fill`')
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: {
        inputRequests: {
          $each: [
            {
              category: 'credential',
              secretName: 'CLINIC_LOOKUP',
              fields,
              site: 'www.clinic.example',
            },
          ],
        },
      },
    })
  })

  test('a saved value is for the site of the open request that asks for its field', () => {
    const request = (id: string, site: string, name: string) => ({
      id,
      category: 'credential' as const,
      question: 'Needed for the lookup.',
      secretName: 'CLINIC_LOOKUP',
      fields: [{ name, label: 'National ID number' }],
      site,
      askedAt: new Date(),
      status: 'open' as const,
    })
    const one = { inputRequests: [request('a', 'www.clinic.example', 'NATIONAL_ID')] }

    expect(siteAskedFor(one, 'NATIONAL_ID')).toBe('www.clinic.example')
    // The request's own name is what an older app saves: it is no field, so it has no site.
    expect(siteAskedFor(one, 'CLINIC_LOOKUP')).toBeUndefined()
    expect(siteAskedFor({}, 'NATIONAL_ID')).toBeUndefined()
    // Two open requests that disagree leave it unbound, and `fill` then refuses the file.
    expect(
      siteAskedFor(
        { inputRequests: [...one.inputRequests, request('b', 'other.example', 'NATIONAL_ID')] },
        'NATIONAL_ID',
      ),
    ).toBeUndefined()
  })

  // An app that predates `fields` draws a card only from `secretName`. Without one
  // it would show a plain question, answered by typing the details into the chat.
  test('request_user_decision refuses fields an older app could not ask for securely', async () => {
    const ask = decisionToolModule({ publish: () => Promise.resolve() }).handlers(
      ctx,
    ).request_user_decision!
    const fields = [{ name: 'NATIONAL_ID', label: 'National ID number' }]
    const base = { label: 'Ask', question: 'Needed for the lookup.', site: 'www.clinic.example' }
    const asked = conversationUpdates.length

    for (const input of [
      { ...base, category: 'credential', fields },
      { ...base, category: 'preference', secretName: 'CLINIC_LOOKUP', fields },
      { ...base, category: 'credential', secretName: 'CLINIC_LOOKUP', fields, site: undefined },
      {
        ...base,
        category: 'credential',
        secretName: 'CLINIC_LOOKUP',
        fields,
        site: 'https://x.example/a',
      },
      {
        ...base,
        category: 'credential',
        secretName: 'CLINIC_LOOKUP',
        fields,
        site: 'WWW.Clinic.Example',
      },
      { ...base, category: 'credential', secretName: 'CLINIC_LOOKUP' },
      {
        ...base,
        category: 'credential',
        secretName: 'CLINIC_LOOKUP',
        fields: [...fields, ...fields],
      },
    ])
      expect((await ask(input)).isError).toBe(true)
    expect(conversationUpdates).toHaveLength(asked)
  })

  test("request_user_decision keeps an integration request's providers for its Connect card", async () => {
    await decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx)
      .request_user_decision!({
      label: 'Ask to connect Linear',
      category: 'integration',
      question: 'Connect Linear for this task.',
      providers: ['linear'],
    })

    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: { inputRequests: { $each: [{ category: 'integration', providers: ['linear'] }] } },
    })
  })

  test("request_user_decision keeps a request for the member's own credential exactly", async () => {
    await decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx)
      .request_user_decision!({
      label: 'Ask for your own GitHub',
      category: 'integration',
      question: 'Select your own GitHub for this task.',
      credentials: [{ provider: 'personal', id: 'github' }],
    })

    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: {
        inputRequests: {
          $each: [
            { category: 'integration', credentials: [{ provider: 'personal', id: 'github' }] },
          ],
        },
      },
    })
  })

  // #8110: nothing on such a card could answer it.
  test.each([
    ['selected and connected opens no card', ['github'], {}, true],
    [
      'selected but needing a reconnect still asks',
      ['github'],
      { reconnectRequiredAt: new Date() },
      false,
    ],
    ['connected but not selected still asks', [], {}, false],
  ])("the member's own GitHub %s", async (_, personalCredentialIds, account, refused) => {
    storedConversation = {
      sessionId: ctx.sessionId,
      userId: ctx.userId,
      teamId: ctx.teamId,
      credentialAccess: { personalCredentialIds },
    }
    foundConversations = [
      { _id: { toHexString: () => 'a1' }, provider: 'github', login: 'octo', ...account },
    ]
    const asked = conversationUpdates.length
    const result = await decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx)
      .request_user_decision!({
      label: 'Ask for your own GitHub',
      category: 'integration',
      question: 'Select your own GitHub for this task.',
      credentials: [{ provider: 'personal', id: 'github' }],
    })

    expect(Boolean(result.isError)).toBe(refused)
    expect(conversationUpdates.length > asked).toBe(!refused)
  })

  // #8116: the same dead card for a custom MCP server.
  test.each([
    ['selected and signed in opens no card', true, {}, true],
    [
      'selected but needing a new sign-in still asks',
      true,
      { reconnectRequiredAt: new Date() },
      false,
    ],
    ['signed in but not selected still asks', false, {}, false],
  ])('a custom MCP server %s', async (_, selected, grant, refused) => {
    const serverId = 'a'.repeat(24)
    const url = 'https://mcp.example.com/mcp'

    storedConversation = {
      sessionId: ctx.sessionId,
      userId: ctx.userId,
      teamId: ctx.teamId,
      credentialAccess: { mcpServerIds: selected ? [serverId] : [] },
    }
    // One document that reads as both the team's server and the member's grant for it.
    foundConversations = [
      {
        _id: { toHexString: () => serverId },
        authType: 'oauth',
        url,
        customMcpServerId: serverId,
        customMcpServerUrl: url,
        ...grant,
      },
    ]
    const asked = conversationUpdates.length
    const result = await decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx)
      .request_user_decision!({
      label: 'Sign in to the server',
      category: 'integration',
      question: 'Sign in to the team MCP server.',
      credentials: [{ provider: 'mcp', id: serverId }],
    })

    expect(Boolean(result.isError)).toBe(refused)
    expect(conversationUpdates.length > asked).toBe(!refused)
  })

  test('only the own GitHub or Linear can be named as a credential', async () => {
    await expect(
      decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx).request_user_decision!(
        {
          label: 'Ask for a team installation',
          category: 'integration',
          question: 'Select the installation.',
          credentials: [{ provider: 'github', id: '166381069' }],
        },
      ),
    ).resolves.toMatchObject({ isError: true })
  })

  test('a question names any access or the own credential, never both', async () => {
    await expect(
      decisionToolModule({ publish: () => Promise.resolve() }).handlers(ctx).request_user_decision!(
        {
          label: 'Ask for GitHub',
          category: 'integration',
          question: 'Select GitHub.',
          providers: ['github'],
          credentials: [{ provider: 'personal', id: 'github' }],
        },
      ),
    ).resolves.toMatchObject({ isError: true })
  })

  test('request_user_decision keeps its body for the Inbox and returns the requestId', async () => {
    const result = await decisionToolModule({ publish: async () => {} }).handlers(ctx)
      .request_user_decision!({
      label: 'Ask about the database',
      category: 'approval',
      question: 'Delete the staging database?',
      body: 'It has had no connections for **30 days**.',
      options: ['Delete', 'Keep'],
    })
    const { requestId } = result.structuredContent as { requestId: string }
    const [, update] = conversationUpdates.at(-1)!

    expect(requestId).toStartWith('nuphos-')
    // So a post can show the card live (#6602).
    expect(result.structuredContent).toMatchObject({
      ref: { kind: 'decision', id: requestId },
      uri: `nuphos://decision/${requestId}`,
    })
    expect(update).toMatchObject({
      $push: {
        inputRequests: {
          $each: [{ id: requestId, body: 'It has had no connections for **30 days**.' }],
        },
      },
    })
  })

  test('update_user_decision changes only the fields passed, on an open request', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const result = await tools.update_user_decision!({
      label: 'Add the backup option',
      requestId: 'nuphos-1',
      options: ['Delete', 'Keep', 'Back up, then delete'],
    })

    expect(result.isError).toBeFalsy()
    expect(conversationUpdates.at(-1)).toEqual([
      {
        sessionId: 'conv-1',
        userId: 'u1',
        inputRequests: { $elemMatch: { id: 'nuphos-1', connectorChange: null } },
      },
      {
        $set: {
          'inputRequests.$.options': ['Delete', 'Keep', 'Back up, then delete'],
          // When it was last rewritten, which the Inbox shows (#3470).
          'inputRequests.$.updatedAt': expect.any(Date),
        },
      },
    ])
  })

  test('update_user_decision rejects bad input and an answered request', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const before = conversationUpdates.length

    expect((await tools.update_user_decision!({ label: 'x', requestId: 'nuphos-1' })).isError).toBe(
      true,
    )
    expect(
      (await tools.update_user_decision!({ label: 'x', requestId: 'nuphos-1', options: ['one'] }))
        .isError,
    ).toBe(true)
    expect(conversationUpdates).toHaveLength(before)
    matchedCount = 0
    expect(
      (await tools.update_user_decision!({ label: 'x', requestId: 'nuphos-1', question: 'Now?' }))
        .isError,
    ).toBe(true)
  })

  test('update_user_decision replaces the questions and rewrites them after the body', async () => {
    storedConversation = {
      inputRequests: [
        {
          id: 'nuphos-1',
          question: 'Rollout?',
          body: 'CI passed.\n\n---\n\nRisks.\n\n---\n\n**1. Old?**\n\n**2. Older?**',
          questions: [{ question: 'Old?' }, { question: 'Older?' }],
          status: 'open',
        },
      ],
    }
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const result = await tools.update_user_decision!({
      label: 'Ask about regions too',
      requestId: 'nuphos-1',
      questions: [
        { question: 'Which regions?', options: ['us', 'eu'], multiSelect: true },
        { question: 'Keep the old\n\n---\n\ncluster?' },
      ],
    })

    expect(result.isError).toBeFalsy()
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $set: {
        'inputRequests.$.questions': [
          { question: 'Which regions?', options: ['us', 'eu'], multiSelect: true },
          { question: 'Keep the old\n\n---\n\ncluster?' },
        ],
        // Written on single lines, so the last separator is always the one added.
        'inputRequests.$.body':
          'CI passed.\n\n---\n\nRisks.\n\n---\n\n**1. Which regions?** (any number)\n- us\n- eu\n\n**2. Keep the old --- cluster?**',
      },
    })
  })

  test('withdraw_user_decision takes an open request this conversation asked, or one about it, off the list', async () => {
    storedConversation = { inputRequests: [{ id: 'nuphos-1', question: 'Approve the plan?' }] }
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const result = await tools.withdraw_user_decision!({ label: 'Withdraw', requestId: 'nuphos-1' })

    expect(result.structuredContent).toMatchObject({ status: 'withdrawn' })
    expect(conversationUpdates.at(-1)).toEqual([
      {
        userId: 'u1',
        'inputRequests.id': 'nuphos-1',
        $or: [
          { sessionId: 'conv-1' },
          { inputRequests: { $elemMatch: { id: 'nuphos-1', about: 'conv-1' } } },
        ],
      },
      {
        $pull: { inputRequests: { id: 'nuphos-1' } },
        // What became of it, so a post that points to it still reads (#6602).
        $push: {
          closedInputRequests: {
            $each: [{ id: 'nuphos-1', question: 'Approve the plan?', outcome: 'withdrawn' }],
            $slice: -50,
          },
        },
      },
    ])
  })

  test('update_user_decision corrects only a request this conversation asked, never one about it', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)

    await tools.update_user_decision!({
      label: 'Correct',
      requestId: 'nuphos-1',
      question: 'Approve the new plan?',
    })

    expect(conversationUpdates.at(-1)?.[0]).toMatchObject({ sessionId: 'conv-1', userId: 'u1' })
    expect(JSON.stringify(conversationUpdates.at(-1)?.[0])).not.toContain('about')
  })

  test('several related questions and a multi-select go out as one card, kept for the Inbox', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const questions = [
      {
        question: 'Which regions?',
        options: ['us-east', 'eu-west', 'ap-south'],
        multiSelect: true,
      },
      { question: 'Keep the old cluster?', options: ['Keep', 'Delete'] },
    ]
    const result = await tools.request_user_decision!({
      label: 'Ask about the rollout',
      category: 'preference',
      question: 'How should the rollout go?',
      body: 'Two choices decide it.',
      questions,
    })

    expect(result.isError).toBeFalsy()
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: { inputRequests: { $each: [{ question: 'How should the rollout go?', questions }] } },
    })
    // Written out in the body for clients that draw only question and body.
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: {
        inputRequests: {
          $each: [
            {
              body: 'Two choices decide it.\n\n---\n\n**1. Which regions?** (any number)\n- us-east\n- eu-west\n- ap-south\n\n**2. Keep the old cluster?**\n- Keep\n- Delete',
            },
          ],
        },
      },
    })
  })

  test('one question with its choices in options still goes out', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const result = await tools.request_user_decision!({
      label: 'Ask about versions',
      category: 'preference',
      question: 'Upgrade from 1.2 to 1.3 now?',
      body: '1.3 fixes the importer.',
      options: ['Upgrade (Recommended)', 'Later'],
    })

    expect(result.isError).toBeFalsy()
  })

  test('a question longer than one short line is refused, telling the agent to use body', async () => {
    const frames: Record<string, unknown>[] = []
    const before = conversationUpdates.length
    const result = await decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers(ctx).request_user_decision!({
      label: 'Ask about the cluster',
      category: 'approval',
      question: `Delete the staging cluster? ${'It has been idle for thirty days and costs money. '.repeat(3)}`,
      body: 'Idle for 30 days.',
    })

    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(
      'question: Keep the question short (at most 64 wide, where a CJK character counts as 2: about 64 Latin or 32 CJK characters) and put the details in `body`.',
    )
    expect(frames).toEqual([])
    expect(conversationUpdates).toHaveLength(before)
  })

  test('a question of 64 Latin characters or 32 CJK ones still goes out', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)

    for (const question of [
      `${'x'.repeat(63)}?`,
      '是否同意部署到正式環境並重新啟動服務'.repeat(2).slice(0, 32),
    ]) {
      const result = await tools.request_user_decision!({
        label: 'Ask',
        category: 'preference',
        question,
        body: 'Context.',
      })

      expect(result.isError).toBeFalsy()
    }
  })

  test('a CJK question counts two per character, so 33 are refused', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const result = await tools.request_user_decision!({
      label: 'Ask',
      category: 'preference',
      question: `${'是'.repeat(32)}？`,
      body: 'Context.',
    })

    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('at most 64 wide')
  })

  test('an emoji question counts two per emoji, so 33 are refused and 32 are not', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const ask = (count: number) =>
      tools.request_user_decision!({
        label: 'Ask',
        category: 'preference',
        question: '🚀'.repeat(count),
        body: 'Context.',
      })

    expect((await ask(32)).isError).toBeFalsy()
    expect((await ask(33)).isError).toBe(true)
  })

  test('update_user_decision refuses a question over the limit too', async () => {
    const result = await decisionToolModule({ publish: async () => {} }).handlers(ctx)
      .update_user_decision!({ label: 'x', requestId: 'nuphos-1', question: 'x'.repeat(65) })

    expect(result.isError).toBe(true)
  })

  test('a question the user decides without its own card needs a body', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const before = conversationUpdates.length

    for (const category of ['preference', 'approval', 'risk_tradeoff']) {
      const result = await tools.request_user_decision!({
        label: 'Ask',
        category,
        question: 'Ship it?',
        options: ['Ship', 'Wait'],
      })

      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain(
        "body: Put what the user needs to decide in `body`; the question is only the card's short title.",
      )
    }
    expect(conversationUpdates).toHaveLength(before)
  })

  test('a question with expiresAt keeps it to be withdrawn then; one already past is refused', async () => {
    const handlers = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const ask = (expiresAt: string) =>
      handlers.request_user_decision!({
        label: 'Ask about the call',
        category: 'approval',
        question: 'Join the weekly sync?',
        body: 'It starts at 10:00 and ends at 10:30.',
        options: ['Join', 'Skip'],
        expiresAt,
      })
    const later = new Date(Date.now() + 30 * 60_000)

    await ask(later.toISOString())
    const [, update] = conversationUpdates.at(-1)!

    expect(update).toMatchObject({ $push: { inputRequests: { $each: [{ expiresAt: later }] } } })

    const past = await ask(new Date(Date.now() - 60_000).toISOString())

    expect(past.isError).toBe(true)
    expect(JSON.stringify(past.content)).toContain('expiresAt must be in the future')
  })

  test('request_user_decision refuses a parameter it does not take, naming it', async () => {
    const frames: Record<string, unknown>[] = []
    const result = await decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers(ctx).request_user_decision!({
      label: 'Ask',
      category: 'preference',
      question: 'Which region?',
      body: 'Both are free.',
      choices: ['us-east-1', 'eu-west-1'],
    })

    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain("Unrecognized key(s) in object: 'choices'")
    expect(frames).toEqual([])
  })

  test('an integration decision carries its providers to the Desktop Connect card', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers(ctx)
    const result = await tools.request_user_decision!({
      label: 'Ask to connect Linear',
      category: 'integration',
      question: 'Filing the ticket needs a Linear workspace.',
      providers: ['linear'],
    })

    expect(result.structuredContent).toMatchObject({
      status: 'awaiting_user_decision',
      providers: ['linear'],
    })
    expect(frames[0]).toMatchObject({ input: { providers: ['linear'] } })
    expect(await listPendingPreviewWaits(ctx.userId, ctx.sessionId)).toEqual([])
  })

  test('without a Desktop session the integration question goes out without a card', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers({ ...ctx, localTools: false })
    const result = await tools.request_user_decision!({
      label: 'Ask to connect Linear',
      category: 'integration',
      question: 'Filing the ticket needs a Linear workspace.',
      providers: ['linear'],
    })

    expect(result.structuredContent).not.toHaveProperty('providers')
    expect((result.structuredContent as { instruction: string }).instruction).not.toContain('card')
    expect(frames[0]).not.toMatchObject({ input: { providers: ['linear'] } })
    // The question still records them, so selecting Linear in the picker answers it.
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: { inputRequests: { $each: [{ providers: ['linear'] }] } },
    })
  })

  test('a credential decision with a secretName asks for the Desktop secure input card', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers(ctx)
    const result = await tools.request_user_decision!({
      label: 'Ask for the OpenAI key',
      category: 'credential',
      question: 'Calling the API needs your OpenAI key.',
      secretName: 'OPENAI_API_KEY',
    })
    const output = result.structuredContent as { secretName?: string; instruction: string }

    expect(output.secretName).toBe('OPENAI_API_KEY')
    expect(output.instruction).toContain('secure input card')
    expect(frames[0]).toMatchObject({ input: { secretName: 'OPENAI_API_KEY' } })
  })

  test('without a Desktop session the secret question goes out without a card', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers({
      ...ctx,
      localTools: false,
    })
    const result = await tools.request_user_decision!({
      label: 'Ask for the OpenAI key',
      category: 'credential',
      question: 'Calling the API needs your OpenAI key.',
      secretName: 'OPENAI_API_KEY',
    })

    expect(result.structuredContent).not.toHaveProperty('secretName')
    expect((result.structuredContent as { instruction: string }).instruction).not.toContain('card')
    // A sub-agent's turn has no Desktop session, yet its owner answers it from the
    // Inbox or a Bot's chat, which draw the secure card from the record.
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: {
        inputRequests: { $each: [{ category: 'credential', secretName: 'OPENAI_API_KEY' }] },
      },
    })
  })

  // A phone runs no local tools, yet it draws the secure input card from the agent's own
  // call. The agent has to be told so, or it believes the person was asked in plain text.
  test('a phone turn asks for a secret with its secure input card', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers({ ...ctx, localTools: false, secretCard: true })
    const result = await tools.request_user_decision!({
      label: 'Ask for the OpenAI key',
      category: 'credential',
      question: 'Calling the API needs your OpenAI key.',
      secretName: 'OPENAI_API_KEY',
    })
    const output = result.structuredContent as { secretName?: string; instruction: string }

    expect(output.secretName).toBe('OPENAI_API_KEY')
    expect(output.instruction).toContain('secure input card')
    expect(frames[0]).toMatchObject({ input: { secretName: 'OPENAI_API_KEY' } })
  })

  test("a phone turn keeps a form's fields and site, and is told to fill them in", async () => {
    const fields = [{ name: 'NATIONAL_ID', label: 'National ID number' }]
    const tools = decisionToolModule({ publish: async () => {} }).handlers({
      ...ctx,
      localTools: false,
      secretCard: true,
    })
    const result = await tools.request_user_decision!({
      label: 'Ask for the lookup details',
      category: 'credential',
      question: 'Looking up your appointment needs these details.',
      secretName: 'CLINIC_LOOKUP',
      fields,
      site: 'www.clinic.example',
    })
    const output = result.structuredContent as {
      fields?: unknown
      site?: string
      instruction: string
    }

    expect(output.fields).toEqual(fields)
    expect(output.site).toBe('www.clinic.example')
    expect(output.instruction).toContain('local_browser `fill`')
  })

  test('a turn with neither capability drops the fields and site with the secret name', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers({
      ...ctx,
      localTools: false,
    })
    const result = await tools.request_user_decision!({
      label: 'Ask for the lookup details',
      category: 'credential',
      question: 'Looking up your appointment needs these details.',
      secretName: 'CLINIC_LOOKUP',
      fields: [{ name: 'NATIONAL_ID', label: 'National ID number' }],
      site: 'www.clinic.example',
    })

    for (const key of ['secretName', 'fields', 'site'])
      expect(result.structuredContent).not.toHaveProperty(key)
  })

  test('a phone turn still asks for a connection in plain text', async () => {
    const tools = decisionToolModule({ publish: async () => {} }).handlers({
      ...ctx,
      localTools: false,
      secretCard: true,
    })
    const result = await tools.request_user_decision!({
      label: 'Ask to connect Linear',
      category: 'integration',
      question: 'Connect Linear for this task.',
      providers: ['linear'],
    })

    expect(result.structuredContent).not.toHaveProperty('providers')
    expect((result.structuredContent as { instruction: string }).instruction).not.toContain('card')
  })

  test('client-side tools publish only the input card and return what the desktop ran', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers(ctx)
    const pending = tools.port_forward_stop!({ id: 'pf-1' })
    const wait = await pendingWait()

    expect(wait.kind).toBe('client-tool')
    // A ref keyed on the tool name would collide across every session running it.
    expect(wait.ref).toBeUndefined()
    expect(frames).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: wait.waitId,
        toolName: 'port_forward_stop',
        input: { id: 'pf-1' },
      },
    ])

    await resolvePreviewDecision({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      waitId: wait.waitId,
      payload: { resumeReason: 'client-tool', output: { ok: true } },
    })
    expect((await pending).structuredContent).toMatchObject({
      tool: 'port_forward_stop',
      output: { ok: true },
    })
  })

  test('a client tool is refused outright where no device can run it', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
    }).handlers({ ...ctx, localTools: false })
    const result = await tools.port_forward_stop!({ id: 'pf-1' })

    expect(result.structuredContent).toMatchObject({
      tool: 'port_forward_stop',
      status: 'unavailable',
      reason: 'no_desktop_session',
    })
    // No card, no wait: there is nothing for the user to act on either way.
    expect(frames).toEqual([])
    expect(await listPendingPreviewWaits(ctx.userId, ctx.sessionId)).toEqual([])
  })

  test('a pending client tool is durable runtime state carrying its full call and owner stream', async () => {
    const tools = decisionToolModule({
      publish: async () => {
        throw new Error('stream already closed')
      },
      runStreamId: async () => 'stream-owner',
      timeoutMs: 10_000,
    }).handlers(ctx)

    void tools.port_forward_stop!({ id: 'pf-1' })
    const wait = await pendingWait()

    // Even with the stream frame lost, the runtime's request list alone is
    // enough for the owning desktop to run the call.
    expect(wait.clientTool).toEqual({
      toolName: 'port_forward_stop',
      input: { id: 'pf-1' },
      streamId: 'stream-owner',
    })
  })

  test('an oversized client tool input stays off the durable request', async () => {
    const tools = decisionToolModule({
      publish: async () => {},
      runStreamId: async () => undefined,
      timeoutMs: 10_000,
    }).handlers(ctx)

    void tools.port_forward_stop!({ id: 'x'.repeat(40_000) })
    const wait = await pendingWait()

    expect(wait.clientTool).toEqual({ toolName: 'port_forward_stop' })
  })

  test('a client tool nobody runs ends the wait and says the desktop did not run it', async () => {
    const frames: Record<string, unknown>[] = []
    const tools = decisionToolModule({
      publish: async (_ctx, frame) => {
        frames.push(frame)
      },
      timeoutMs: 30,
    }).handlers(ctx)
    const body = (await tools.port_forward_list!({})).structuredContent as {
      status: string
      instruction: string
      waited_seconds: number
    }

    expect(body.status).toBe('unanswered')
    expect(body.instruction).toBe(unansweredInstruction('client-tool'))
    expect(body.instruction).not.toContain('has not decided')
    expect(body.waited_seconds).toBeGreaterThanOrEqual(0)
    // The transcript card carries the same verdict as the tool result.
    expect(frames.at(-1)).toMatchObject({ type: 'tool-output-error' })
    // Nothing is left pending for a later turn to trip over.
    expect(await listPendingPreviewWaits(ctx.userId, ctx.sessionId)).toEqual([])
  })

  test('an undecided human card ends the wait without ever implying approval', async () => {
    await registerPreviewWait({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      waitId: 'nuphos-grant-1',
      kind: 'permission-grant',
      ref: 'proposal-1',
    })
    const outcome = await awaitDecisionOnce({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      waitId: 'nuphos-grant-1',
      kind: 'permission-grant',
      timeoutMs: 30,
    })

    expect(outcome.status).toBe('unanswered')
    const instruction = unansweredInstruction('permission-grant')

    expect(instruction).toContain('no longer be applied')
    expect(instruction).toContain('End your turn')
    // The card stays live in the app; only the turn stops holding itself open.
    expect(await listPendingPreviewWaits(ctx.userId, ctx.sessionId)).toEqual([])
  })

  test('list_user_decisions returns only the open questions, oldest first, with any snooze', async () => {
    const at = (iso: string) => new Date(iso)

    storedConversation = {
      inputRequests: [
        {
          id: 'r2',
          category: 'approval',
          question: 'Ship?',
          askedAt: at('2026-01-02'),
          status: 'open',
        },
        {
          id: 'r0',
          category: 'preference',
          question: 'Old',
          askedAt: at('2026-01-01'),
          status: 'answered',
        },
        {
          id: 'r1',
          category: 'preference',
          question: 'Region?',
          options: ['a', 'b'],
          askedAt: at('2026-01-01'),
          snoozedUntil: at('2026-01-03'),
          status: 'open',
        },
      ],
    }
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const result = await tools.list_user_decisions!({ label: 'List my questions' })

    expect(result.structuredContent).toEqual({
      requests: [
        {
          requestId: 'r1',
          category: 'preference',
          question: 'Region?',
          options: ['a', 'b'],
          askedAt: at('2026-01-01'),
          snoozedUntil: at('2026-01-03'),
        },
        { requestId: 'r2', category: 'approval', question: 'Ship?', askedAt: at('2026-01-02') },
      ],
    })
  })

  test('a question answered while the turn runs gives its answer to list, update and withdraw', async () => {
    const { localQueues, pendingKey } = await import('@/lib/agent/pending-messages')
    const key = pendingKey(ctx.userId, ctx.sessionId)
    const notice =
      'Your question (requestId r1) was answered.\nAnswer:\n- Post it? → Yes, without the mention'
    const request = {
      id: 'r1',
      category: 'approval',
      question: 'Post it?',
      askedAt: new Date('2026-01-01'),
      status: 'open',
    } as const

    // The answer took the question off the conversation and waits behind the running turn.
    storedConversation = { inputRequests: [] }
    localQueues.set(key, [
      {
        id: 'm1',
        renderedText: notice,
        source: 'agent.resource',
        receivedAt: new Date().toISOString(),
        answers: request,
      },
    ])
    try {
      const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
      const closed = { requestId: 'r1', status: 'closed', notice }

      expect(
        (await tools.list_user_decisions!({ label: 'List my questions' })).structuredContent,
      ).toMatchObject({ requests: [], closed: [{ requestId: 'r1', notice }] })
      const before = conversationUpdates.length
      const updated = await tools.update_user_decision!({
        label: 'Fix it',
        requestId: 'r1',
        body: 'New draft',
      })

      expect(updated.isError).toBeFalsy()
      expect(updated.structuredContent).toMatchObject(closed)
      const withdrawn = await tools.withdraw_user_decision!({
        label: 'Withdraw it',
        requestId: 'r1',
      })

      expect(withdrawn.isError).toBeFalsy()
      expect(withdrawn.structuredContent).toMatchObject(closed)
      expect(conversationUpdates).toHaveLength(before)
    } finally {
      localQueues.delete(key)
    }
  })

  test('a question that is no longer open, with nothing queued, is not to be asked again', async () => {
    matchedCount = 0
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const result = await tools.withdraw_user_decision!({ label: 'Withdraw it', requestId: 'gone' })

    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('Do not ask it again')
  })

  test('a question shows the finished files it names, kept for the Inbox, never one still uploading', async () => {
    storedConversation = { sessionId: 'conv-1', userId: 'u1', teamId: '0123456789abcdef01234567' }
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const ask = (files: string[]) =>
      tools.request_user_decision!({
        label: 'Ask about the header',
        category: 'approval',
        question: 'Ship the new header?',
        body: 'The new header, as built.',
        options: ['Ship', 'Wait'],
        files,
      })

    const result = await ask(['g-header', 'g-header'])

    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({ files: ['g-header', 'g-header'] })
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: {
        inputRequests: { $each: [{ question: 'Ship the new header?', files: ['g-header'] }] },
      },
    })
    const before = conversationUpdates.length
    const uploading = await ask(['g-uploading'])

    expect(uploading.isError).toBe(true)
    expect(JSON.stringify(uploading.content)).toContain('not finished uploading')
    expect(conversationUpdates).toHaveLength(before)
  })

  test('a question names what it is about: a linked resource, never an unknown ref', async () => {
    storedConversation = { sessionId: 'conv-1', linkedResources: [{ id: 'res-1' }] }
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const ask = (about: string[]) =>
      tools.request_user_decision!({
        label: 'Ask to merge',
        category: 'approval',
        question: 'Merge the PR?',
        body: 'CI is green.',
        options: ['Merge', 'Wait'],
        about,
      })

    expect((await ask(['res-1'])).isError).toBeFalsy()
    expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
      $push: { inputRequests: { $each: [{ question: 'Merge the PR?', about: ['res-1'] }] } },
    })
    const before = conversationUpdates.length
    const unknown = await ask(['res-2'])

    expect(unknown.isError).toBe(true)
    expect(JSON.stringify(unknown.content)).toContain('list_session_resources')
    expect(conversationUpdates).toHaveLength(before)
  })

  test("a question may be about another conversation of the same owner, never another member's or a channel", async () => {
    storedConversation = { sessionId: 'conv-1', userId: 'u1', teamId: 't1' }
    otherConversations = {
      reviewer: { sessionId: 'reviewer', userId: 'u1', teamId: 't1' },
      stranger: { sessionId: 'stranger', userId: 'u2', teamId: 't1' },
      room: { sessionId: 'room', userId: 'u1', teamId: 't1', kind: 'channel' },
    }
    const tools = decisionToolModule({ publish: async () => {} }).handlers(ctx)
    const ask = (about: string[]) =>
      tools.request_user_decision!({
        label: 'Ask to approve',
        category: 'approval',
        question: 'Approve the PR?',
        body: 'CI is green.',
        about,
      })

    try {
      expect((await ask(['reviewer'])).isError).toBeFalsy()
      expect(conversationUpdates.at(-1)?.[1]).toMatchObject({
        $push: { inputRequests: { $each: [{ about: ['reviewer'] }] } },
      })
      for (const ref of ['stranger', 'room']) {
        const refused = await ask([ref])

        expect(refused.isError).toBe(true)
        expect(JSON.stringify(refused.content)).toContain('another conversation you own')
      }
    } finally {
      otherConversations = {}
    }
  })

  test('a wake from a resource lists the open questions about it, and nothing when there are none', () => {
    const conversation = {
      inputRequests: [
        {
          id: 'q1',
          category: 'approval',
          question: 'Merge?',
          about: ['res-1'],
          askedAt: new Date(),
          status: 'open',
        },
        {
          id: 'q2',
          category: 'approval',
          question: 'Old',
          about: ['res-1'],
          askedAt: new Date(),
          status: 'answered',
        },
        {
          id: 'q3',
          category: 'preference',
          question: 'Other',
          askedAt: new Date(),
          status: 'open',
        },
      ],
    } as Parameters<typeof relatedQuestionsNote>[0]
    const note = relatedQuestionsNote(conversation, 'res-1', 'resource')

    expect(note).toContain('- q1: "Merge?"')
    expect(note).not.toContain('q2')
    expect(note).not.toContain('q3')
    expect(note).toContain('withdraw_user_decision')
    expect(relatedQuestionsNote(conversation, 'res-9', 'resource')).toBe('')
  })
})

useFakeRuntimeRequests()
