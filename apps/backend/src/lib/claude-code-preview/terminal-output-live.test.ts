import { describe, expect, test } from 'bun:test'

import { createPreviewToolLog } from '@/routes/agent/chat-preview-tool-log'
import { handlePreviewToolUpdate } from '@/routes/agent/chat-preview-tool-update'

import { signClaims } from './mcp-token'
import { parseToolUpdate } from './preview-agent-update'
import { redactedPromptUpdates } from './redacted-prompt-updates'
import { parseRuntimeFrame } from './runtime-frame'
import { redactStreamedUpdates, sessionTerminalRedactor } from './streamed-token-redaction'

const MAX_TERMINAL_OUTPUT_TAIL_CHARS = 64 * 1024

import type { OpenAbSessionUpdate } from './openab-acp-updates'
import type { PreviewAgentUpdate } from './preview-agent-update'

type ToolUpdate = Extract<PreviewAgentUpdate, { kind: 'tool' }>

const GITHUB_KEY = `ghp_${'A1b2C3d4E5f6'.repeat(3)}`
const ANTHROPIC_KEY = `sk-ant-api03-${'AbCdEf0123456789'.repeat(6)}`
const AWS_KEY = `AKIA${'ABCD'.repeat(4)}`
const SLACK_KEY = `xoxb-123456789012-1234567890123-${'AbCdEf01'.repeat(3)}`
const SKILLS_TOKEN = `nuphos-runtime-skills-v1.${'AbCdEf0123'.repeat(6)}.${'ZyXwVu9876'.repeat(4)}`
const HS256_JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'e30'.repeat(12)}.${'SigValue12'.repeat(5)}`

const SIGNED_TOKEN = signClaims({ sub: 'user-1', own: 'user-1' })
const SIGNED_SKILLS_TOKEN = `nuphos-runtime-skills-v1.${Buffer.from('team-1:user-1').toString('base64url')}.1790000000.${'SigValue12'.repeat(4)}abc`
const cutsOf = (text: string) =>
  Array.from(
    { length: text.length - 1 },
    (_, i) => [text.slice(0, i + 1), text.slice(i + 1)] as const,
  )

// The forms in which a runtime sends the output of a command that still runs.
const liveOutput = (data: string) => ({ terminal_output: data })
const liveOutputOf = (data: string) => ({ terminal_output: { terminal_id: 'call-cut', data } })
const liveDelta = (data: string) => ({ terminal_output_delta: data })
const liveDeltaOf = (data: string) => ({ terminal_output_delta: { terminal_id: 'call-cut', data } })

function toolUpdates(seen: OpenAbSessionUpdate[]): ToolUpdate[] {
  return seen.flatMap((item) =>
    item.kind === 'agent' && item.update.kind === 'tool' ? [item.update] : [],
  )
}

describe('parseToolUpdate terminal output', () => {
  test('parses object _meta.terminal_output as append', () => {
    const update = parseToolUpdate('call-1', {
      sessionUpdate: 'tool_call_update',
      _meta: { terminal_output: { terminal_id: 'call-1', data: 'tick 1\n' } },
    }) as Record<string, unknown>

    expect(update.kind).toBe('tool')
    expect(update.terminalOutput).toEqual({ data: 'tick 1\n', mode: 'append' })
  })

  test('parses string _meta.terminal_output as replace', () => {
    const update = parseToolUpdate('call-2', {
      sessionUpdate: 'tool_call',
      title: 'watch-deploy',
      status: 'in_progress',
      _meta: { terminal_output: 'line 1\nline 2\n' },
    })

    expect(update.kind).toBe('tool')
    if (update.kind === 'tool') {
      expect(update.terminalOutput).toEqual({ data: 'line 1\nline 2\n', mode: 'replace' })
    }
  })

  test('parses string and object _meta.terminal_output_delta as append and ignores empty values', () => {
    const strDelta = parseToolUpdate('call-3', {
      _meta: { terminal_output_delta: 'chunk\n' },
    })
    const objDelta = parseToolUpdate('call-4', {
      _meta: { terminal_output_delta: { terminal_id: 'call-4', data: 'chunk2\n' } },
    })
    const empty = parseToolUpdate('call-5', {
      _meta: { terminal_output: { terminal_id: 'call-5', data: '' } },
    })

    expect(strDelta.kind === 'tool' && strDelta.terminalOutput).toEqual({
      data: 'chunk\n',
      mode: 'append',
    })
    expect(objDelta.kind === 'tool' && objDelta.terminalOutput).toEqual({
      data: 'chunk2\n',
      mode: 'append',
    })
    expect(empty.kind === 'tool' && empty.terminalOutput).toBeUndefined()
  })
})

describe('redactStreamedUpdates for live terminal output', () => {
  test('redacts a provider key split across multiple object terminal_output chunks', () => {
    const seen: OpenAbSessionUpdate[] = []
    const live = redactStreamedUpdates((update) => seen.push(update))
    const chunks = [
      `prefix ${GITHUB_KEY.slice(0, 8)}`,
      GITHUB_KEY.slice(8, 22),
      `${GITHUB_KEY.slice(22)} suffix\n`,
    ]

    for (const data of chunks) {
      live.deliver({
        kind: 'agent',
        update: parseToolUpdate('call-key', {
          _meta: { terminal_output: { terminal_id: 'call-key', data } },
        }),
      })
    }

    const joined = toolUpdates(seen)
      .map((u) => u.terminalOutput?.data ?? '')
      .join('')

    expect(joined).toBe('prefix [REDACTED:github-token] suffix\n')
    expect(joined).not.toContain(GITHUB_KEY)
    expect(joined).not.toContain(GITHUB_KEY.slice(4, 16))
  })

  test('redacts signed JWT and skills tokens split across terminal output chunks', () => {
    const seen: OpenAbSessionUpdate[] = []
    const live = redactStreamedUpdates((update) => seen.push(update))
    const pieces = [
      `jwt=${HS256_JWT.slice(0, 20)}`,
      `${HS256_JWT.slice(20)} skills=${SKILLS_TOKEN.slice(0, 18)}`,
      `${SKILLS_TOKEN.slice(18)} ok\n`,
    ]

    for (const data of pieces) {
      live.deliver({
        kind: 'agent',
        update: parseToolUpdate('call-signed', {
          _meta: { terminal_output: { terminal_id: 'call-signed', data } },
        }),
      })
    }

    const joined = toolUpdates(seen)
      .map((u) => u.terminalOutput?.data ?? '')
      .join('')

    expect(joined).toContain('jwt=[REDACTED:jwt]')
    expect(joined).toContain('skills=[redacted] ok\n')
    expect(joined).not.toContain(HS256_JWT.slice(-12))
    expect(joined).not.toContain(SKILLS_TOKEN.slice(-12))
  })

  test.each([
    ['pieces', liveDelta, liveDelta],
    ['pieces of a terminal', liveDeltaOf, liveDeltaOf],
    ['output of a terminal', liveOutputOf, liveOutputOf],
    ['all output so far, then a piece', liveOutput, liveDelta],
  ])('a signed token cut anywhere between two frames is replaced as one: %s', (_, first, next) => {
    for (const token of [SIGNED_TOKEN, SIGNED_SKILLS_TOKEN])
      for (const [before, after] of cutsOf(`+ TOKEN=${token}\ndone\n`)) {
        const seen: OpenAbSessionUpdate[] = []
        const live = redactStreamedUpdates((update) => seen.push(update))

        for (const _meta of [first(before), next(after)]) {
          const update = { sessionUpdate: 'tool_call_update', status: 'in_progress', _meta }
          const frame = parseRuntimeFrame(
            JSON.stringify({ method: 'session/update', params: { update } }),
          ) as { params: { update: Record<string, unknown> } }

          live.deliver({ kind: 'agent', update: parseToolUpdate('call-cut', frame.params.update) })
        }

        const shown = toolUpdates(seen).map((update) => update.terminalOutput?.data ?? '')

        // A token's first letter alone is shown as it comes.
        expect(shown.join('')).toMatch(/^\+ TOKEN=[en]?\[redacted\]\ndone\n$/)
      }
  })

  test('bounds oversized chunks to the tail and redacts keys at both the cut and trailing boundaries', () => {
    const seen: OpenAbSessionUpdate[] = []
    const live = redactStreamedUpdates((update) => seen.push(update))
    const tailBody = 'b'.repeat(MAX_TERMINAL_OUTPUT_TAIL_CHARS - 120)
    // Place one secret right across the left cut window and another split into the next chunk.
    const oversized =
      'a'.repeat(120_000) +
      GITHUB_KEY +
      'm'.repeat(19_990) +
      tailBody +
      ` tail=${GITHUB_KEY.slice(0, 10)}`

    live.deliver({
      kind: 'agent',
      update: parseToolUpdate('call-big', {
        _meta: { terminal_output: { terminal_id: 'call-big', data: oversized } },
      }),
    })
    live.deliver({
      kind: 'agent',
      update: parseToolUpdate('call-big', {
        _meta: {
          terminal_output: { terminal_id: 'call-big', data: `${GITHUB_KEY.slice(10)} done\n` },
        },
      }),
    })

    const outputs = toolUpdates(seen).flatMap((u) => (u.terminalOutput ? [u.terminalOutput] : []))

    expect(outputs).toHaveLength(2)
    expect(outputs[0]!.mode).toBe('replace')
    expect(outputs[0]!.data.length).toBeLessThanOrEqual(MAX_TERMINAL_OUTPUT_TAIL_CHARS)
    expect(outputs[1]!.mode).toBe('append')
    const combined = outputs.map((o) => o.data).join('')

    expect(combined).toContain('tail=[REDACTED:github-token] done\n')
    expect(combined).not.toContain(GITHUB_KEY)
    expect(combined).not.toContain(GITHUB_KEY.slice(0, 10))
    expect(combined).not.toContain(GITHUB_KEY.slice(-10))
  })

  test('never emits plaintext terminal output for E2EE teams or unconfirmed autonomous teams', () => {
    const sealedSeen: OpenAbSessionUpdate[] = []
    const sealedLive = redactStreamedUpdates(
      (update) => sealedSeen.push(update),
      () => true,
    )

    sealedLive.deliver({
      kind: 'agent',
      update: parseToolUpdate('call-e2e', {
        title: 'Run echo secret',
        status: 'in_progress',
        _meta: { terminal_output: { terminal_id: 'call-e2e', data: 'plaintext stdout\n' } },
      }),
    })
    expect(toolUpdates(sealedSeen)[0]?.terminalOutput).toBeUndefined()

    const unconfirmedSeen: OpenAbSessionUpdate[] = []
    const unconfirmedLive = redactStreamedUpdates(
      (update) => unconfirmedSeen.push(update),
      () => false,
      () => false,
    )

    unconfirmedLive.deliver({
      kind: 'agent',
      update: parseToolUpdate('call-auto', {
        title: 'Run echo secret',
        status: 'in_progress',
        _meta: { terminal_output: 'plaintext stdout\n' },
      }),
    })
    expect(toolUpdates(unconfirmedSeen)[0]?.terminalOutput).toBeUndefined()
  })

  test('drops terminalOutput on completed or failed updates and ignores late output after finish', () => {
    for (const terminalStatus of ['completed', 'failed'] as const) {
      const seen: OpenAbSessionUpdate[] = []
      const live = redactStreamedUpdates((update) => seen.push(update))

      live.deliver({
        kind: 'agent',
        update: parseToolUpdate('call-done', {
          title: 'Bash',
          status: 'in_progress',
          _meta: {
            terminal_output: { terminal_id: 'call-done', data: `x ${GITHUB_KEY.slice(0, 12)}` },
          },
        }),
      })
      live.deliver({
        kind: 'agent',
        update: parseToolUpdate('call-done', {
          title: 'Bash',
          status: terminalStatus,
          _meta: { terminal_output: 'final output\n' },
        }),
      })
      live.deliver({
        kind: 'agent',
        update: parseToolUpdate('call-done', {
          title: 'Bash',
          status: 'in_progress',
          _meta: {
            terminal_output: { terminal_id: 'call-done', data: `${GITHUB_KEY.slice(12)} late\n` },
          },
        }),
      })

      const updates = toolUpdates(seen)

      expect(updates[1]?.terminalOutput).toBeUndefined()
      expect(updates[2]?.terminalOutput).toBeUndefined()
      const joined = updates.map((u) => u.terminalOutput?.data ?? '').join('')

      expect(joined).not.toContain(GITHUB_KEY.slice(12))
    }
  })

  test('redacts tokens split between a short prefix chunk and a large append', () => {
    const samples = [
      { name: 'github', key: GITHUB_KEY },
      { name: 'anthropic', key: ANTHROPIC_KEY },
      { name: 'aws', key: AWS_KEY },
      { name: 'slack', key: SLACK_KEY },
    ]

    for (const { name, key } of samples) {
      for (const split of [6, 12, Math.floor(key.length / 2)]) {
        const seen: OpenAbSessionUpdate[] = []
        const live = redactStreamedUpdates((update) => seen.push(update))
        const rest = key.slice(split)
        const filler = 'z'.repeat(MAX_TERMINAL_OUTPUT_TAIL_CHARS - 2)

        live.deliver({
          kind: 'agent',
          update: parseToolUpdate(`call-large-${name}-${String(split)}`, {
            _meta: { terminal_output: { data: `x ${key.slice(0, split)}` } },
          }),
        })
        live.deliver({
          kind: 'agent',
          update: parseToolUpdate(`call-large-${name}-${String(split)}`, {
            _meta: { terminal_output: { data: `${rest}\n${filler}` } },
          }),
        })

        const joined = toolUpdates(seen)
          .map((u) => u.terminalOutput?.data ?? '')
          .join('')

        expect(joined).not.toContain(rest.slice(-8))
        expect(joined).not.toContain(key)
      }
    }
  })

  test('preserves per-tool streaming state across many concurrent commands', () => {
    const seen: OpenAbSessionUpdate[] = []
    const live = redactStreamedUpdates((update) => seen.push(update))
    const count = 135

    for (let i = 0; i < count; i++) {
      live.deliver({
        kind: 'agent',
        update: parseToolUpdate(`call-many-${String(i)}`, {
          _meta: { terminal_output: { data: `cmd ${String(i)} ${GITHUB_KEY.slice(0, 12)}` } },
        }),
      })
    }
    for (let i = 0; i < count; i++) {
      live.deliver({
        kind: 'agent',
        update: parseToolUpdate(`call-many-${String(i)}`, {
          _meta: { terminal_output: { data: `${GITHUB_KEY.slice(12)} ok\n` } },
        }),
      })
    }

    const joined = toolUpdates(seen)
      .map((u) => u.terminalOutput?.data ?? '')
      .join('')

    expect(joined.split('[REDACTED:github-token]').length - 1).toBe(count)
    expect(joined).not.toContain(GITHUB_KEY.slice(12))
  })

  test('preserves streaming state across turn end, flush, and prompt-to-observer handover', () => {
    const seen: OpenAbSessionUpdate[] = []
    const live = redactStreamedUpdates((update) => seen.push(update))

    live.deliver({
      kind: 'agent',
      update: parseToolUpdate('call-bg', {
        _meta: { terminal_output: { data: `bg ${GITHUB_KEY.slice(0, 12)}` } },
      }),
    })
    live.deliver({ kind: 'status', status: 'idle' })
    live.flush()
    live.deliver({
      kind: 'agent',
      update: parseToolUpdate('call-bg', {
        _meta: { terminal_output: { data: `${GITHUB_KEY.slice(12)} done\n` } },
      }),
    })

    const joined = toolUpdates(seen)
      .map((u) => u.terminalOutput?.data ?? '')
      .join('')

    expect(joined).toBe('bg [REDACTED:github-token] done\n')
    expect(joined).not.toContain(GITHUB_KEY.slice(12))

    // Shared per-session redactor carries stream state from a prompt to the autonomous observer.
    const session = {}
    const promptSeen: PreviewAgentUpdate[] = []
    const observerSeen: OpenAbSessionUpdate[] = []
    const prompt = redactedPromptUpdates(
      () => {},
      (u) => promptSeen.push(u),
      undefined,
      false,
      session,
    )
    const observer = redactStreamedUpdates(
      (u) => observerSeen.push(u),
      () => false,
      () => true,
      sessionTerminalRedactor(session),
    )

    prompt.onAgentUpdate(
      parseToolUpdate('call-handover', {
        _meta: { terminal_output: { data: `start ${GITHUB_KEY.slice(0, 12)}` } },
      }),
    )
    prompt.flush()
    observer.deliver({
      kind: 'agent',
      update: parseToolUpdate('call-handover', {
        _meta: { terminal_output: { data: `${GITHUB_KEY.slice(12)} end\n` } },
      }),
    })

    const promptOut = promptSeen
      .map((u) => (u.kind === 'tool' ? (u.terminalOutput?.data ?? '') : ''))
      .join('')
    const observerOut = toolUpdates(observerSeen)
      .map((u) => u.terminalOutput?.data ?? '')
      .join('')

    expect(promptOut + observerOut).toBe('start [REDACTED:github-token] end\n')
    expect(observerOut).not.toContain(GITHUB_KEY.slice(12))
  })

  test('keeps per-tool stream state intact while live output is temporarily gated', () => {
    const samples = [
      { name: 'github', key: GITHUB_KEY },
      { name: 'anthropic', key: ANTHROPIC_KEY },
      { name: 'aws', key: AWS_KEY },
      { name: 'slack', key: SLACK_KEY },
    ]

    for (const { name, key } of samples) {
      // Case 1: prefix arrives while allowed, an output-less update arrives while gated, remainder arrives after.
      let allowed = true
      const seen1: OpenAbSessionUpdate[] = []
      const live1 = redactStreamedUpdates(
        (update) => seen1.push(update),
        () => false,
        () => allowed,
      )

      live1.deliver({
        kind: 'agent',
        update: parseToolUpdate(`call-gated-1-${name}`, {
          _meta: { terminal_output: { data: `x ${key.slice(0, 12)}` } },
        }),
      })
      allowed = false
      live1.deliver({
        kind: 'agent',
        update: parseToolUpdate(`call-gated-1-${name}`, { status: 'in_progress' }),
      })
      allowed = true
      live1.deliver({
        kind: 'agent',
        update: parseToolUpdate(`call-gated-1-${name}`, {
          _meta: { terminal_output: { data: `${key.slice(12)} y\n` } },
        }),
      })
      const joined1 = toolUpdates(seen1)
        .map((u) => u.terminalOutput?.data ?? '')
        .join('')

      expect(joined1).not.toContain(key.slice(12))
      expect(joined1).not.toContain(key)

      // Case 2: prefix itself arrives while gated, remainder arrives after.
      allowed = false
      const seen2: OpenAbSessionUpdate[] = []
      const live2 = redactStreamedUpdates(
        (update) => seen2.push(update),
        () => false,
        () => allowed,
      )

      live2.deliver({
        kind: 'agent',
        update: parseToolUpdate(`call-gated-2-${name}`, {
          _meta: { terminal_output: { data: `x ${key.slice(0, 12)}` } },
        }),
      })
      expect(toolUpdates(seen2)[0]?.terminalOutput).toBeUndefined()
      allowed = true
      live2.deliver({
        kind: 'agent',
        update: parseToolUpdate(`call-gated-2-${name}`, {
          _meta: { terminal_output: { data: `${key.slice(12)} y\n` } },
        }),
      })
      const joined2 = toolUpdates(seen2)
        .map((u) => u.terminalOutput?.data ?? '')
        .join('')

      expect(joined2).not.toContain(key.slice(12))
      expect(joined2).not.toContain(key)
    }
  })
})

describe('handlePreviewToolUpdate live tool-output-delta', () => {
  test('emits tool-output-delta without duplicating tool-input-available or storing output in toolLog', () => {
    const frames: Record<string, unknown>[] = []
    const log = createPreviewToolLog()

    handlePreviewToolUpdate(
      (f) => frames.push(f),
      log,
      parseToolUpdate('call-1', {
        sessionUpdate: 'tool_call',
        title: 'Run echo hello',
        status: 'in_progress',
        rawInput: { command: 'echo hello' },
        content: [{ type: 'terminal', terminalId: 'call-1' }],
      }) as ToolUpdate,
    )
    handlePreviewToolUpdate(
      (f) => frames.push(f),
      log,
      parseToolUpdate('call-1', {
        sessionUpdate: 'tool_call_update',
        _meta: { terminal_output: { terminal_id: 'call-1', data: 'hello\n' } },
      }) as ToolUpdate,
    )
    handlePreviewToolUpdate(
      (f) => frames.push(f),
      log,
      parseToolUpdate('call-1', {
        sessionUpdate: 'tool_call_update',
        _meta: { terminal_output: 'replaced\n' },
      }) as ToolUpdate,
    )

    expect(frames).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: 'call-1',
        toolName: 'Run echo hello',
        input: { command: 'echo hello' },
      },
      {
        type: 'tool-output-delta',
        toolCallId: 'call-1',
        toolName: 'Run echo hello',
        stream: 'stdout',
        delta: 'hello\n',
      },
      {
        type: 'tool-output-delta',
        toolCallId: 'call-1',
        toolName: 'Run echo hello',
        stream: 'stdout',
        delta: 'replaced\n',
        replace: true,
      },
    ])
    expect(log.list()).toHaveLength(1)
    expect(log.list()[0]!.output).toBeUndefined()
  })
})
