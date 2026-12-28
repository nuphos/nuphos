import { describe, expect, test } from 'bun:test'

import { toolResult } from '@/lib/mcp/protocol'

import { approveAppForComputerUse, approvedFirst } from './local-cua-approval'

import type { AppApprovalDeps } from './local-cua-approval'
import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'
import type { ToolResult } from '@/lib/mcp/protocol'

const ctx: PreviewToolContext = { userId: 'u1', teamId: 't1', sessionId: 's1', locale: 'en' }
const request = {
  message: 'Allow Computer Use to use "Finder"?',
  meta: { tool_params: { app: 'finder' } },
}

function harness(overrides: Partial<AppApprovalDeps>) {
  const frames: Record<string, unknown>[] = []
  const waits: Record<string, unknown>[] = []
  const deps: AppApprovalDeps = {
    bypass: () => Promise.resolve(false),
    publish: (_ctx, frame) => {
      frames.push(frame)

      return Promise.resolve()
    },
    register: (wait) => {
      waits.push(wait)

      return Promise.resolve({ ...wait, waitId: wait.waitId ?? 'w', createdAt: 0 })
    },
    await: () => Promise.reject(new Error('unexpected wait')),
    handOff: () => Promise.resolve(),
    list: () => Promise.resolve(() => Promise.resolve()),
    timeoutMs: 1_000,
    ownerBotChat: () => Promise.resolve(false),
    ...overrides,
  }

  return { deps, frames, waits }
}

const decided = (decision: string) => () =>
  Promise.resolve({
    status: 'decided' as const,
    decision: { payload: { decision }, resolvedAt: 0 },
  })

describe('approveAppForComputerUse', () => {
  test('parks the turn on its own card and returns the answer', async () => {
    const { deps, frames, waits } = harness({ await: decided('approved') })

    expect(await approveAppForComputerUse(ctx, request, deps)).toBe(true)
    const card = frames[0]?.toolCallId

    // A runtime's own kind of prompt, so the Bot chat, Slack and Discord can answer it.
    expect(waits).toEqual([
      {
        userId: 'u1',
        sessionId: 's1',
        kind: 'agent-permission',
        ref: card,
        toolCall: { title: request.message, input: { app: 'finder' } },
      },
    ])

    // A card of Nuphos's own, which a new message does not cancel.
    expect(card).toStartWith('nuphos-card-')
    expect(frames.map((frame) => frame.type)).toEqual([
      'tool-input-available',
      'tool-approval-request',
      'tool-output-available',
    ])

    expect(frames[0]).toMatchObject({ input: { title: request.message } })
    expect(frames[1]).toMatchObject({ toolCallId: card, approvalId: 'openab:w' })
    expect(frames[1]?.options).toContainEqual(expect.objectContaining({ kind: 'allow_once' }))
  })

  test('returns the answer only once the turn is on the stream the answer opened', async () => {
    const handedOff: [string | undefined, number][] = []
    const { deps, frames } = harness({
      await: () =>
        Promise.resolve({
          status: 'decided' as const,
          decision: { payload: { decision: 'approved' }, streamId: 'st-2', resolvedAt: 0 },
        }),
      handOff: (_ctx, streamId) => {
        handedOff.push([streamId, frames.length])

        return Promise.resolve()
      },
    })

    expect(await approveAppForComputerUse(ctx, request, deps)).toBe(true)
    // Before the card's result, so the result and the next call reach the answering client.
    expect(handedOff).toEqual([['st-2', 2]])
    expect(frames.at(-1)).toMatchObject({ type: 'tool-output-available' })
  })

  test('keeps the card listed for the turn until the turn is on the answering stream', async () => {
    const events: string[] = []
    const { deps } = harness({
      await: decided('approved'),
      list: (wait) => {
        events.push(`list:${wait.waitId}`)

        return Promise.resolve(() => {
          events.push(`unlist:${wait.waitId}`)

          return Promise.resolve()
        })
      },
      handOff: () => {
        events.push('hand-off')

        return Promise.resolve()
      },
    })

    expect(await approveAppForComputerUse(ctx, request, deps)).toBe(true)
    expect(events).toEqual(['list:w', 'hand-off', 'unlist:w'])
  })

  test('takes the card off the list when the wait fails', async () => {
    const events: string[] = []
    const { deps } = harness({
      list: () =>
        Promise.resolve(() => {
          events.push('unlist')

          return Promise.resolve()
        }),
    })

    await expect(approveAppForComputerUse(ctx, request, deps)).rejects.toThrow('unexpected wait')
    expect(events).toEqual(['unlist'])
  })

  test('a rejection or an unanswered card is not an approval', async () => {
    const rejected = harness({ await: decided('rejected') })

    expect(await approveAppForComputerUse(ctx, request, rejected.deps)).toBe(false)
    expect(rejected.frames.at(-1)).toMatchObject({ type: 'tool-output-error' })
    const unanswered = harness({
      await: () =>
        Promise.resolve({ status: 'unanswered' as const, payload: {}, cardText: 'timed out' }),
    })

    expect(await approveAppForComputerUse(ctx, request, unanswered.deps)).toBe(false)
  })

  test('Full Access approves without a wait but leaves the decision in the transcript', async () => {
    const { deps, frames, waits } = harness({ bypass: () => Promise.resolve(true) })

    expect(await approveAppForComputerUse(ctx, request, deps)).toBe(true)
    expect(waits).toEqual([])
    expect(frames[1]).toMatchObject({
      type: 'authorization-decision',
      decision: 'allow',
      layer: 'bypass',
    })
  })
})

test('a shared turn uses the conversation Full Access mode for app approval', async () => {
  const { deps, waits } = harness({
    bypass: async (sessionId, userId) => {
      expect([sessionId, userId]).toEqual(['s1', 'owner'])

      return true
    },
  })

  expect(
    await approveAppForComputerUse({ ...ctx, conversationOwnerUserId: 'owner' }, request, deps),
  ).toBe(true)

  expect(waits).toEqual([])
})

const text = (result: ToolResult) => (result.content[0] as { text: string }).text

describe('approvedFirst', () => {
  const ran: string[] = []
  const module: PreviewToolModule = {
    definitions: [{ name: 'local_exec' }, { name: 'vault_list' }, { name: 'brand_new' }],
    handlers: () => ({
      local_exec: (args) => {
        ran.push(`local_exec ${String(args.command)}`)

        return Promise.resolve(toolResult({ stdout: 'ok' }))
      },
      vault_list: () => {
        ran.push('vault_list')

        return Promise.resolve(toolResult({ items: [] }))
      },
      brand_new: () => {
        ran.push('brand_new')

        return Promise.resolve(toolResult({}))
      },
    }),
  }
  const call = async (
    deps: AppApprovalDeps,
    over: Partial<PreviewToolContext> = {},
    name = 'local_exec',
  ) => {
    ran.length = 0
    const handlers = approvedFirst(module, deps).handlers({ ...ctx, ...over })

    return handlers[name]!({ command: 'ls' })
  }

  test.each([['opencode'], ['codex'], ['claude-code'], ['antigravity'], [undefined]])(
    'asks on a card in Auto mode on %p, and runs once approved',
    async (agentRuntime) => {
      const { deps, frames, waits } = harness({ await: decided('approved') })
      const result = await call(deps, { agentRuntime })

      expect(result.isError).toBeUndefined()
      expect(ran).toEqual(['local_exec ls'])
      expect(waits).toEqual([
        expect.objectContaining({
          kind: 'agent-permission',
          ref: frames[0]?.toolCallId,
          toolCall: { title: 'local_exec', input: { command: 'ls' } },
        }),
      ])
      expect(frames.map((frame) => frame.type)).toEqual([
        'tool-input-available',
        'tool-approval-request',
        'tool-output-available',
      ])
      expect(frames[0]).toMatchObject({ toolName: 'local_exec', input: { command: 'ls' } })
    },
  )

  test('does not run what the person does not approve', async () => {
    const { deps } = harness({ await: decided('rejected') })
    const result = await call(deps, { agentRuntime: 'opencode' })

    expect(result.isError).toBe(true)
    expect(text(result)).toBe('Not run: local_exec was not approved.')
    expect(ran).toEqual([])
  })

  test('runs at once with Full Access, without a card', async () => {
    const { deps, frames, waits } = harness({ bypass: () => Promise.resolve(true) })
    const result = await call(deps, { agentRuntime: 'opencode', turnOrigin: 'trigger' })

    expect(result.isError).toBeUndefined()
    expect(ran).toEqual(['local_exec ls'])
    expect([frames, waits]).toEqual([[], []])
  })

  test.each([['opencode'], ['codex'], ['claude-code'], ['antigravity'], [undefined]])(
    'refuses an automatic turn on %p, which nobody is there to approve',
    async (agentRuntime) => {
      const { deps, frames, waits } = harness({})
      const result = await call(deps, { agentRuntime, turnOrigin: 'trigger' })

      expect(result.isError).toBe(true)
      expect(text(result)).toStartWith('Not run: nuphos-tools: local_exec needs approval')
      expect(ran).toEqual([])
      expect([frames, waits]).toEqual([[], []])
    },
  )

  test("still asks an automatic turn in the owner's own Bot chat", async () => {
    const { deps, waits } = harness({
      await: decided('approved'),
      ownerBotChat: () => Promise.resolve(true),
    })
    const result = await call(deps, { agentRuntime: 'opencode', turnOrigin: 'trigger' })

    expect(result.isError).toBeUndefined()
    expect(ran).toEqual(['local_exec ls'])
    expect(waits).toHaveLength(1)
  })

  test('asks about a tool that states no answer', async () => {
    const { deps, waits } = harness({ await: decided('rejected') })
    const result = await call(deps, {}, 'brand_new')

    expect(result.isError).toBe(true)
    expect(waits).toHaveLength(1)
    expect(ran).toEqual([])
  })

  test('runs a tool that needs no approval at once', async () => {
    const { deps, frames } = harness({})
    const result = await call(
      deps,
      { agentRuntime: 'opencode', turnOrigin: 'trigger' },
      'vault_list',
    )

    expect(result.isError).toBeUndefined()
    expect(ran).toEqual(['vault_list'])
    expect(frames).toEqual([])
  })
})

describe('approvedFirst on a foreground local_cua call', () => {
  const ran: unknown[] = []
  const module: PreviewToolModule = {
    definitions: [{ name: 'local_cua' }],
    handlers: () => ({
      local_cua: (args) => {
        ran.push(args)

        return Promise.resolve(toolResult({}))
      },
    }),
  }
  const call = (deps: AppApprovalDeps, args: Record<string, unknown>) => {
    ran.length = 0

    return approvedFirst(module, deps).handlers(ctx).local_cua!(args)
  }
  const click = (extra: Record<string, unknown>) => ({ tool: 'click', arguments: extra })

  test.each([
    ['an argument', click({ delivery_mode: 'foreground' })],
    [
      'a step',
      {
        tool: 'run_steps',
        arguments: { steps: [{ click: { delivery_mode: 'foreground' } }] },
      },
    ],
    ['a batch fallback', { tool: 'run_steps', arguments: { foreground_fallback: true } }],
    [
      'a script',
      {
        tool: 'run_script',
        arguments: { script: "await cua.click({ delivery_mode: 'foreground' })" },
      },
    ],
    ['a capitalized value', click({ delivery_mode: 'Foreground' })],
    ['the dispatch alias', click({ dispatch: 'foreground' })],
    [
      'a script with a line break before the value',
      { tool: 'run_script', arguments: { script: 'click({"delivery_mode":\n"foreground"})' } },
    ],
    ['a replayed recording', { tool: 'replay_trajectory', arguments: { dir: '/recordings/1' } }],
    ['a fallback given as text', { tool: 'run_steps', arguments: { foreground_fallback: 'True' } }],
    ['bring_to_front', { tool: 'bring_to_front', arguments: { pid: 1 } }],
    ['a step shorthand', { tool: 'run_steps', arguments: { steps: [{ bring_to_front: {} }] } }],
    ['desktop scope', click({ scope: 'desktop', x: 1, y: 2 })],
    ['a desktop target', click({ target: { kind: 'desktop' } })],
  ])('asks under Full Access when it is in %s', async (_where, args) => {
    const { deps, waits } = harness({
      bypass: () => Promise.resolve(true),
      await: decided('rejected'),
    })
    const result = await call(deps, args)

    expect(text(result)).toBe('Not run: local_cua was not approved.')
    expect(waits).toHaveLength(1)
    expect(ran).toEqual([])
  })

  test.each([
    ['in the background', click({ delivery_mode: 'background' })],
    ['with no delivery mode', click({ x: 1, y: 2 })],
    ['that only types the word', { tool: 'type_text', arguments: { text: 'foreground' } }],
  ])('runs at once under Full Access %s', async (_how, args) => {
    const { deps, waits } = harness({ bypass: () => Promise.resolve(true) })

    expect((await call(deps, args)).isError).toBeUndefined()
    expect(waits).toEqual([])
    expect(ran).toEqual([args])
  })

  test('does not suggest Full Access to an automatic turn, which already has it', async () => {
    ran.length = 0
    const { deps } = harness({ bypass: () => Promise.resolve(true) })
    const automatic = approvedFirst(module, deps).handlers({ ...ctx, turnOrigin: 'trigger' })
    const result = await automatic.local_cua!(click({ delivery_mode: 'foreground' }))

    expect(text(result)).toContain('even under Full Access')
    expect(text(result)).not.toContain('switch')
    expect(ran).toEqual([])
  })
})
