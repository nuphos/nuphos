import { generateKeyPairSync } from 'node:crypto'

import { expect, test } from 'bun:test'

import { setInternalTokenSignerForTest } from '@/lib/internal-token'
import { localSigner } from '@/lib/internal-token/signer'
import { redactTokenShapesSync } from '@/lib/secrets/scan'

import { mintPreviewMcpToken, signClaims } from './mcp-token'
import { chunkUpdate } from './openab-text-updates'
import { parseRuntimeFrame } from './runtime-frame'
import { mintRuntimeSkillsToken } from './runtime-skills-token'
import { redactStreamedUpdates } from './streamed-token-redaction'

import type { OpenAbSessionUpdate } from './openab-acp-updates'

const token = await mintPreviewMcpToken({
  userId: 'u1',
  sessionId: 'conv-1',
  teamId: 't1',
  apiOrigin: 'https://backend.test',
})
// Its payload holds a nested object, which reads like the start of another token.
const delegations = await Promise.all(
  ['conv-1', 'conv-12', 'conv-123'].map((sessionId) =>
    mintPreviewMcpToken({
      userId: 'u1',
      sessionId,
      teamId: 't1',
      apiOrigin: 'https://backend.test',
      actor: 'session:parent',
    }),
  ),
)
// Whether it does depends on the length of what stands before it, also of the issuer.
const delegated = delegations.find((each) => each.split('eyJ').length > 3)!
const cut = Math.floor(token.length / 2)

function collect() {
  const seen: OpenAbSessionUpdate[] = []
  const live = redactStreamedUpdates((update) => seen.push(update))
  const emitted = () =>
    seen
      .map((update) =>
        update.kind === 'text'
          ? update.text
          : update.kind === 'agent' && update.update.kind === 'thought'
            ? `<${update.update.text}>`
            : `|${update.kind}|`,
      )
      .join('')

  return { seen, live, emitted }
}

test('a token split across streamed chunks is never emitted, in any chunk', () => {
  const { seen, live, emitted } = collect()

  for (const chunk of ['token: ', token.slice(0, cut), `${token.slice(cut)} done`]) {
    live.deliver({ kind: 'text', text: chunk })
  }
  live.flush()

  expect(emitted()).toBe('token: [redacted] done')
  for (const update of seen) expect(JSON.stringify(update)).not.toContain(token.slice(0, 12 + 8))
})

test('held text survives interleaved updates and is released when the turn ends', () => {
  const { live, emitted } = collect()

  live.deliver({ kind: 'text', text: `key ${token.slice(0, cut)}` })
  live.deliver({ kind: 'status', status: 'active' })
  live.deliver({ kind: 'agent', update: { kind: 'thought', text: `think ${token.slice(0, cut)}` } })
  live.deliver({ kind: 'text', text: token.slice(cut) })
  live.deliver({ kind: 'agent', update: { kind: 'thought', text: token.slice(cut) } })
  live.deliver({ kind: 'text', text: ' tail ey' })
  live.deliver({ kind: 'complete' })
  live.deliver({ kind: 'text', text: 'last' })
  live.flush()

  expect(emitted()).toBe('key |status|<think >[redacted]<[redacted]> tail ey|complete|last')
})

test('a split right after a token’s first characters is still caught', () => {
  for (const at of [1, 2, 3, 40]) {
    const { live, emitted } = collect()

    live.deliver({ kind: 'text', text: `see ${token.slice(0, at)}` })
    live.deliver({ kind: 'text', text: token.slice(at, at + 20) })
    expect(emitted()).not.toContain(token.slice(at, at + 20))
    live.deliver({ kind: 'text', text: `${token.slice(at + 20)}.` })
    live.flush()
    expect(emitted()).not.toContain(token.slice(-20))
    expect(emitted()).toEndWith('[redacted].')
  }
})

test('ordinary text streams through without being held', () => {
  const { live, emitted } = collect()

  live.deliver({ kind: 'text', text: 'the key is' })
  live.deliver({ kind: 'text', text: ' here' })
  expect(emitted()).toBe('the key is here')
})

test('a key printed by a tool is redacted in the streamed tool update', () => {
  const { seen, live } = collect()
  const secret = 'Zx9'.repeat(14)
  const tool = {
    kind: 'tool' as const,
    toolCallId: 'call-1',
    title: 'Bash',
    status: 'completed',
    rawInput: { command: 'cat ~/.aws/credentials' },
    rawOutput: { stdout: `aws_secret_access_key = ${secret}\n` },
    contentText: `aws_secret_access_key = ${secret}`,
  }

  live.deliver({ kind: 'agent', update: tool })

  expect(JSON.stringify(seen)).not.toContain(secret)
  expect(seen[0]).toMatchObject({
    update: {
      rawInput: tool.rawInput,
      contentText: 'aws_secret_access_key = [REDACTED:aws-secret]',
    },
  })
})

test.each(['\n', '\r\n', '\t', '%3D'])(
  'a key right after %j is redacted in a tool update',
  (before) => {
    const { seen, live } = collect()
    const stdout = (value: string) => ({ stdout: `line${before}${value}` })

    live.deliver({
      kind: 'agent',
      update: {
        kind: 'tool',
        toolCallId: 'c1',
        title: 'Bash',
        status: 'completed',
        rawOutput: stdout('ghp_abcdefghijklmnopqrstuvwxyz0123 sk-proj-a1B2_c3-D4e5F6g7H8i9J0'),
      },
    })

    expect(seen).toMatchObject([
      { update: { rawOutput: stdout('[REDACTED:github-token] [REDACTED:openai]') } },
    ])
  },
)

test.each(['%3D', '%253D', String.raw`\n`, String.raw`\u000b`])(
  'a token right after a literal %s is caught wherever the text is split',
  (before) => {
    const text = `see ${before}${token} done`

    for (let at = 1; at < text.length; at++) {
      const { live, emitted } = collect()

      live.deliver({ kind: 'text', text: text.slice(0, at) })
      live.deliver({ kind: 'text', text: text.slice(at) })
      live.flush()
      // A chunk that ends on the token's first letter has already sent that letter.
      const first = at === text.indexOf(token) + 1 ? 'e' : ''

      expect(emitted()).toBe(`see ${before}${first}[redacted] done`)
    }
    const { live, emitted } = collect()

    for (const character of text) live.deliver({ kind: 'text', text: character })
    live.flush()
    expect(emitted()).toBe(`see ${before}e[redacted] done`)
  },
)

test('an update without a key is passed through as the same object', () => {
  const { seen, live } = collect()
  const update: OpenAbSessionUpdate = { kind: 'status', status: 'active' }

  live.deliver(update)
  expect(seen[0]).toBe(update)
})

test('a runtime thread going idle releases held text first', () => {
  const { live, emitted } = collect()

  live.deliver({ kind: 'text', text: 'done ey' })
  live.deliver({ kind: 'status', status: 'idle' })
  expect(emitted()).toBe('done ey|status|')
})

test('sealed text is never held, so it stays ahead of the tool call that follows', () => {
  const { live, emitted } = collect()
  // Envelopes back to back whose ciphertext happens to spell a token's first letters.
  const sealed = [`e2e1.1.${'A'.repeat(40)}eyJ${'B'.repeat(40)}`, `e2e1.1.${'C'.repeat(60)}ey`]

  for (const envelope of sealed) live.deliver({ kind: 'text', text: envelope })
  live.deliver({ kind: 'status', status: 'active' })
  expect(emitted()).toBe(`${sealed.join('')}|status|`)
  // A token begun after sealed text is held as before.
  live.deliver({ kind: 'text', text: ` ${token.slice(0, cut)}` })
  expect(emitted()).toBe(`${sealed.join('')}|status| `)
})

test('a token glued to sealed text is held wherever its beginning is split', () => {
  // The envelope ends in `-`, so a token right after it still starts at a word boundary.
  const envelope = `e2e1.1.${'A'.repeat(59)}-`

  for (const glued of [token, 'nuphos-runtime-skills-v1.c2tpbGxz']) {
    for (let at = 2; at <= glued.indexOf('.'); at++) {
      const { live, emitted } = collect()

      live.deliver({ kind: 'text', text: envelope + glued.slice(0, at) })
      live.deliver({ kind: 'text', text: `${glued.slice(at)} done` })
      live.flush()
      expect(emitted()).toBe(`${envelope}[redacted] done`)
    }
  }
})

test('an ES256 token is held wherever its header is split, in plain or sealed text', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })

  // With an internal-token signer, the backend signs ES256 tokens, whose header is not HS256's.
  await setInternalTokenSignerForTest(
    localSigner(privateKey.export({ type: 'pkcs8', format: 'pem' })),
  )
  try {
    const es256 = await mintPreviewMcpToken({
      userId: 'u1',
      sessionId: 'conv-1',
      teamId: 't1',
      apiOrigin: 'https://backend.test',
    })
    const header = Buffer.from(es256.slice(0, es256.indexOf('.')), 'base64url').toString()

    expect(JSON.parse(header)).toMatchObject({ alg: 'ES256' })
    for (const before of ['token: ', `e2e1.1.${'A'.repeat(59)}-`]) {
      for (let at = 2; at <= es256.indexOf('.'); at++) {
        const { live, emitted } = collect()

        live.deliver({ kind: 'text', text: before + es256.slice(0, at) })
        live.deliver({ kind: 'text', text: `${es256.slice(at)} done` })
        live.flush()
        expect(emitted()).toBe(`${before}[redacted] done`)
      }
    }
  } finally {
    await setInternalTokenSignerForTest(null)
  }
})

const skills = mintRuntimeSkillsToken('t1', 'u1')

/** Streams `pieces` as the runtime does, one frame each, and ends the turn. `@` is sent as `escape`. */
function streamFrames(pieces: string[], sessionUpdate = 'agent_message_chunk', escape = '@') {
  const { live, emitted } = collect()

  for (const text of pieces) {
    const frame = parseRuntimeFrame(
      JSON.stringify({ params: { update: { sessionUpdate, content: { text } } } }).replaceAll(
        '@',
        escape,
      ),
    ) as { params: { update: Record<string, unknown> } }
    const update = chunkUpdate(sessionUpdate, frame.params.update)

    if (update) live.deliver(update)
  }
  live.flush()

  return emitted()
}

test.each([
  ['a space', ' done'],
  ['a comma', ', done'],
  ['a backtick', '` done'],
  ['Chinese punctuation', '，完成'],
  ['an escape', '%0Adone'],
  ['the end of the turn', ''],
])('a skills token followed by %s is caught wherever the text is split', (_name, after) => {
  const text = `see ${skills}${after}`

  for (let at = 0; at <= text.length; at++) {
    // A piece that ends on the token's first letter has already sent that letter.
    const first = at === text.indexOf(skills) + 1 ? 'n' : ''

    expect(streamFrames([text.slice(0, at), text.slice(at)])).toBe(`see ${first}[redacted]${after}`)
  }
})

test.each([1, 2, 3, 4, 8, 20, 60])('a skills token in pieces of %d is caught', (size) => {
  const text = `see ${skills} and ${skills}`
  const pieces = text.match(new RegExp(`.{1,${String(size)}}`, 'gu')) ?? []

  for (const kind of ['agent_message_chunk', 'agent_thought_chunk'])
    expect(streamFrames(pieces, kind).replaceAll(/[<>]/gu, '')).toMatch(
      /^see n?\[redacted\] and n?\[redacted\]$/u,
    )
})

test.each([4, 20])(
  'a skills token in pieces of %d gets one marker around other updates',
  (size) => {
    const next = `nuphos-runtime-skills-v1.ZTJlOmZha2U.1700000000000.${'e2eFake'.repeat(7).slice(0, 43)}`
    const pieces = `\nskills ${next}, end`.match(new RegExp(`[^]{1,${String(size)}}`, 'gu')) ?? []
    const updates: OpenAbSessionUpdate[] = [
      { kind: 'status', status: 'active' },
      { kind: 'agent', update: { kind: 'runtime-state', snapshot: { state: 'active' } } },
      between['a tool call']!,
    ]

    for (const kind of ['text', 'thought'] as const)
      for (const update of updates)
        for (let at = 0; at <= pieces.length; at++) {
          const { live, emitted } = collect()

          for (const piece of pieces.slice(0, at)) live.deliver(say[kind](piece))
          live.deliver(update)
          for (const piece of pieces.slice(at)) live.deliver(say[kind](piece))
          live.flush()
          expect(emitted().replaceAll(/[<>]|\|\w+\|/gu, '')).toBe('\nskills [redacted], end')
        }
  },
)

test.each<[string, OpenAbSessionUpdate]>([
  ['state', { kind: 'agent', update: { kind: 'runtime-state', snapshot: { state: 'active' } } }],
  ['status', { kind: 'status', status: 'active' }],
  ['usage', { kind: 'agent', update: { kind: 'turn-usage', usage: {} } }],
  ['settings', { kind: 'session-config', options: [] }],
  ['suggestion', { kind: 'prompt-suggestion', suggestion: 'go on' }],
  ['background work', { kind: 'async-task', asyncTaskId: 'task-1', phase: 'spawned' }],
])('the %s of a running turn between two pieces of text does not split a key', (_, quiet) => {
  const pieces = `said ghp_${'e2eFakeSaid0'.repeat(3)}, end`.match(/.{1,5}/gu) ?? []

  for (const kind of ['text', 'thought'] as const)
    for (let at = 1; at < pieces.length; at++) {
      const { live, emitted } = collect()

      for (const piece of pieces.slice(0, at)) live.deliver(say[kind](piece))
      live.deliver(quiet)
      for (const piece of pieces.slice(at)) live.deliver(say[kind](piece))
      live.flush()
      expect(emitted().replaceAll(/[<>]|\|[\w-]+\|/gu, '')).toBe(
        'said [REDACTED:github-token], end',
      )
    }
})

test('a token that goes on in another message gets its marker there too', () => {
  const { live, emitted } = collect()

  live.deliver({ kind: 'text', text: `see ${skills.slice(0, 40)}`, messageId: 'm1' })
  live.deliver({ kind: 'text', text: `${skills.slice(40)}, end`, messageId: 'm2' })
  live.flush()

  expect(emitted()).toBe('see [redacted][redacted], end')
})

test('a complete skills token is not held until after the next tool call', () => {
  const { live, emitted } = collect()

  live.deliver({ kind: 'text', text: `see ${skills.slice(0, 40)}` })
  live.deliver({ kind: 'text', text: skills.slice(40) })
  live.deliver({ kind: 'status', status: 'active' })

  expect(emitted()).toBe('see [redacted]|status|')
})

test('a run far longer than any skills token is masked without waiting for its end', () => {
  const { live, emitted } = collect()

  for (const text of ['see nuphos-runtime-skills-v1.', ...Array<string>(150).fill('A1b2')])
    live.deliver({ kind: 'text', text })

  expect(emitted()).toStartWith('see [redacted]')
})

test('an unfinished skills token is masked when the turn ends', () => {
  for (const at of [skills.length - 1, skills.length - 20, skills.indexOf('.') + 2])
    for (const split of [1, 5, 26])
      expect(streamFrames([`see ${skills.slice(0, split)}`, skills.slice(split, at)])).toMatch(
        /^see n?\[redacted\]$/u,
      )
})

test('text that only names the skills token format stays as it is', () => {
  for (const text of [
    'the prefix is `nuphos-runtime-skills-v1.` here',
    'nuphos-runtime-skills-v1.<subject>.<expiry>',
    'see nuphos-runtime-skills-v1 and nuphos-runtime-skills-v2.abc',
  ])
    for (let at = 0; at <= text.length; at++)
      expect(streamFrames([text.slice(0, at), text.slice(at)])).toBe(text)
})

test('a token that begins a new message is caught, whatever the last message ended with', () => {
  for (const next of [token, skills])
    for (const before of ['Working', 'Done', 'see ', 'Checking the key', 'menu', 'option n'])
      for (let at = 2; at <= next.length; at++) {
        const { live, emitted } = collect()

        live.deliver({ kind: 'text', text: before, messageId: 'm1' })
        live.deliver({ kind: 'text', text: next.slice(0, at), messageId: 'm2' })
        live.deliver({ kind: 'text', text: `${next.slice(at)} done`, messageId: 'm2' })
        live.flush()
        expect(emitted()).toBe(`${before}[redacted] done`)
      }
})

test('a whole token in one piece is caught when the last piece ended in a letter', () => {
  for (const next of [token, skills])
    for (const kind of ['agent_message_chunk', 'agent_thought_chunk'])
      expect(streamFrames(['Working', next, ' done'], kind).replaceAll(/[<>]/gu, '')).toBe(
        'Working[redacted] done',
      )
})

test('a token split after its first letter is caught across two messages', () => {
  for (const next of [token, skills]) {
    const { live, emitted } = collect()

    live.deliver({ kind: 'text', text: `see ${next.slice(0, 1)}`, messageId: 'm1' })
    live.deliver({ kind: 'text', text: `${next.slice(1)} done`, messageId: 'm2' })
    live.flush()
    expect(emitted()).toBe(`see ${next.slice(0, 1)}[redacted] done`)
  }
})

test('a token that begins a new message is caught after text that looks like one', () => {
  for (const next of [token, skills])
    for (const before of ['it starts with eyJ', 'see eyJhbGciOiJub25lIn0.eyJhIjoxfQ.c2ln', 'nup'])
      for (const at of [3, 40, next.length]) {
        const { live, emitted } = collect()

        live.deliver({ kind: 'text', text: before, messageId: 'm1' })
        live.deliver({ kind: 'text', text: next.slice(0, at), messageId: 'm2' })
        live.deliver({ kind: 'text', text: `${next.slice(at)} done`, messageId: 'm2' })
        live.flush()
        expect(emitted()).toBe(`${redactTokenShapesSync(before)}[redacted] done`)
      }
})

test('a token split in two messages is caught wherever it is split', () => {
  expect(delegated.split('eyJ').length).toBeGreaterThan(3)
  for (const next of [token, skills, delegated])
    for (let at = 1; at < next.length; at++) {
      const { live, emitted } = collect()

      live.deliver({ kind: 'text', text: `see ${next.slice(0, at)}`, messageId: 'm1' })
      live.deliver({ kind: 'text', text: `${next.slice(at)} done`, messageId: 'm2' })
      live.flush()
      expect(emitted()).toMatch(/^see [en]?(?:\[redacted\]){1,2} done$/u)
    }
})

test('text held at the end of a message keeps its message when the next one begins', () => {
  const { seen, live } = collect()

  live.deliver({ kind: 'text', text: 'Checking the key', messageId: 'm1' })
  live.deliver({ kind: 'text', text: 'Done. ', messageId: 'm2' })
  live.flush()

  const textOf = (messageId: string) =>
    seen
      .flatMap((update) =>
        update.kind === 'text' && update.messageId === messageId ? [update.text] : [],
      )
      .join('')

  expect(textOf('m1')).toBe('Checking the key')
  expect(textOf('m2')).toBe('Done. ')
})

test('tokens with nothing between them are all caught, split at every point', () => {
  const both = [skills + skills, skills + token]

  for (const pair of both)
    for (let at = 0; at <= pair.length; at++)
      expect(streamFrames([`see ${pair.slice(0, at)}`, `${pair.slice(at)} done`])).toMatch(
        /^see n?\[redacted\](?:[en]?\[redacted\])? done$/u,
      )
})

test('three tokens of any kind with nothing between them are caught, split at every point', () => {
  const kinds = [token, skills, delegated]
  const runs = kinds.flatMap((a) => kinds.flatMap((b) => kinds.map((c) => a + b + c)))

  for (const run of runs)
    for (let at = 0; at <= run.length; at++)
      expect(streamFrames([`see ${run.slice(0, at)}`, `${run.slice(at)} done`])).toMatch(
        /^see (?:[en]?\[redacted\]){1,3} done$/u,
      )
  // Every split of 27 runs: about 1 to 5 s on CI runners, past the default 5 s on a slow one.
}, 30_000)

test('an ES256 token between two other tokens is caught, split at every point', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })

  await setInternalTokenSignerForTest(
    localSigner(privateKey.export({ type: 'pkcs8', format: 'pem' })),
  )
  try {
    const es256 = await mintPreviewMcpToken({
      userId: 'u1',
      sessionId: 'conv-1',
      teamId: 't1',
      apiOrigin: 'https://backend.test',
    })

    for (const run of [skills + es256 + skills, token + es256 + token])
      for (let at = 0; at <= run.length; at++)
        expect(streamFrames([`see ${run.slice(0, at)}`, `${run.slice(at)} done`])).toMatch(
          /^see (?:[en]?\[redacted\]){1,3} done$/u,
        )
    for (const first of [skills, token])
      for (let at = 1; at < es256.length; at++) {
        const { live, emitted } = collect()

        for (const piece of [first + es256.slice(0, 1), es256.slice(1, at), es256.slice(at)]) {
          live.deliver({ kind: 'text', text: piece })
          live.deliver(between['a tool call']!)
        }
        live.flush()
        expect(emitted()).not.toContain(es256.slice(-12))
      }
  } finally {
    await setInternalTokenSignerForTest(null)
  }
})

test('a token after the end of a turn is caught, whatever the last turn ended with', () => {
  for (const next of [token, skills, delegated])
    for (const at of [1, 2, 3, 40, next.length - 1]) {
      const { live, emitted } = collect()

      live.deliver({ kind: 'text', text: 'Working' })
      live.deliver({ kind: 'status', status: 'idle' })
      live.deliver({ kind: 'text', text: next.slice(0, at) })
      live.deliver({ kind: 'text', text: `${next.slice(at)} done` })
      live.flush()
      expect(emitted()).toMatch(/^Working\|status\|[en]?\[redacted\] done$/u)
    }
})

test('a token that begins a piece is caught when the text before it ended in a letter', () => {
  for (const next of [token, skills, delegated])
    for (const at of [3, 40, next.length - 1])
      expect(streamFrames(['Working', next.slice(0, at), `${next.slice(at)} done`])).toBe(
        'Working[redacted] done',
      )
})

test('a token that began a piece is caught when it goes on in the next message', () => {
  for (const next of [token, skills, delegated])
    for (let at = 3; at < next.length; at++) {
      const { live, emitted } = collect()

      live.deliver({ kind: 'text', text: 'Working', messageId: 'm1' })
      live.deliver({ kind: 'text', text: next.slice(0, at), messageId: 'm1' })
      live.deliver({ kind: 'text', text: `${next.slice(at)} done`, messageId: 'm2' })
      live.flush()
      expect(emitted()).toMatch(/^Working(?:\[redacted\]){1,2} done$/u)
    }
})

test('thousands of small pieces that read like token starts stay quick', () => {
  const { live, emitted } = collect()

  for (let i = 0; i < 2000; i++) live.deliver({ kind: 'text', text: 'eyJ' })
  live.flush()
  expect(emitted()).toBe('eyJ'.repeat(2000))
})

const say = {
  text: (text: string): OpenAbSessionUpdate => ({ kind: 'text', text }),
  thought: (text: string): OpenAbSessionUpdate => ({
    kind: 'agent',
    update: { kind: 'thought', text },
  }),
}
const between: Record<string, OpenAbSessionUpdate> = {
  'a runtime snapshot that ends the turn': {
    kind: 'agent',
    update: { kind: 'runtime-state', snapshot: { state: 'idle' } },
  },
  'a runtime snapshot of a failed turn': {
    kind: 'agent',
    update: { kind: 'runtime-state', snapshot: { state: 'active', phase: 'failed' } },
  },
  'a tool call': {
    kind: 'agent',
    update: { kind: 'tool', toolCallId: 'c1', title: 'Bash', status: 'completed' },
  },
}

for (const [name, update] of Object.entries(between))
  for (const kind of ['text', 'thought'] as const) {
    test(`a token in ${kind} after ${name} is caught wherever it is split`, () => {
      for (const next of [token, skills, delegated])
        for (let at = 1; at < next.length; at++) {
          const { live, emitted } = collect()

          live.deliver(say[kind]('Working'))
          live.deliver(update)
          live.deliver(say[kind](next.slice(0, at)))
          live.deliver(say[kind](`${next.slice(at)} done`))
          live.flush()
          expect(emitted().replaceAll(/[<>]/gu, '')).toMatch(
            /^Working\|agent\|[en]?\[redacted\] done$/u,
          )
        }
    })
  }

test('a token split around a tool call is caught wherever it is split', () => {
  for (const kind of ['text', 'thought'] as const)
    for (const next of [token, skills, delegated])
      for (let at = 1; at < next.length; at++) {
        const { live, emitted } = collect()

        live.deliver(say[kind](`see ${next.slice(0, at)}`))
        live.deliver(between['a tool call']!)
        live.deliver(say[kind](`${next.slice(at)} done`))
        live.flush()
        expect(emitted().replaceAll(/[<>]/gu, '')).toMatch(
          /^see (?:[en]?\|agent\|\[redacted\]|\[redacted\]\|agent\|(?:\[redacted\])?) done$/u,
        )
      }
})

test.each(['my chat', 'chat.1', '對話'])('a skills token for conversation %j is caught', (id) => {
  const next = mintRuntimeSkillsToken('t1', 'u1', undefined, id)

  for (const kind of ['text', 'thought'] as const)
    for (const update of Object.values(between))
      for (let at = 1; at < next.length; at++) {
        const { live, emitted } = collect()

        live.deliver(say[kind](`see ${next.slice(0, at)}`))
        live.deliver(update)
        live.deliver(say[kind](`${next.slice(at)} done`))
        live.flush()
        expect(emitted()).not.toContain(next.slice(-12))
        expect(emitted().replaceAll(/[<>]/gu, '')).toEndWith(' done')
      }
})

test.each(['', '.', '-', '_'])('a token with %j before it is caught in a split run', (by) => {
  for (const kind of ['text', 'thought'] as const)
    for (const first of [token, skills])
      for (const next of [token, skills, delegated].map((after) => by + after))
        for (let at = 1; at < next.length; at++)
          for (const pieces of [[first, next.slice(0, at)], [first + next.slice(0, at)]]) {
            const { live, emitted } = collect()

            for (const piece of ['see ', ...pieces]) live.deliver(say[kind](piece))
            live.deliver(between['a tool call']!)
            live.deliver(say[kind](`${next.slice(at)} done`))
            live.flush()
            expect(emitted()).not.toContain(next.slice(-12))
            expect(emitted().replaceAll(/[<>]/gu, '')).toEndWith(' done')
          }
})

test('a runtime snapshot that ends the turn releases held text first', () => {
  const { live, emitted } = collect()

  live.deliver(say.text('done ey'))
  live.deliver(between['a runtime snapshot that ends the turn']!)
  expect(emitted()).toBe('done ey|agent|')
})

test('a token in text that resumes after a thought is caught', () => {
  const { live, emitted } = collect()

  live.deliver(say.text('Working'))
  live.deliver(say.thought('hm'))
  live.deliver(say.text('e'))
  live.deliver(say.text(`${token.slice(1)} done`))
  live.flush()
  expect(emitted()).toBe('Working<hm>e[redacted] done')
})

test('a token after many pieces that read like token starts is caught', () => {
  for (const kind of ['text', 'thought'] as const)
    for (const next of [token, skills, delegated])
      for (let count = 1; count <= 12; count++)
        for (const at of [3, 40, next.length - 1]) {
          const { live, emitted } = collect()

          for (let i = 0; i < count; i++) live.deliver(say[kind]('eyJ'))
          live.deliver(say[kind](next.slice(0, at)))
          live.deliver(say[kind](`${next.slice(at)} done`))
          live.flush()
          expect(emitted().replaceAll(/[<>]/gu, '')).toMatch(/^(?:eyJ)*\[redacted\] done$/u)
        }
})

// A whole token that another issuer signed.
const foreignHs256 = `${token.slice(0, token.lastIndexOf('.'))}.${'Ab3_'.repeat(11).slice(0, 43)}`

const breaks: Record<string, OpenAbSessionUpdate[]> = {
  nothing: [],
  'a tool call': [between['a tool call']!],
  'the end of a turn': [{ kind: 'status', status: 'idle' }],
}

for (const [name, updates] of Object.entries(breaks))
  test.each(['text', 'thought'] as const)(
    `a token in %s sent in several pieces is caught with ${name} in between`,
    (kind) => {
      for (const next of [token, skills, delegated])
        for (const pieces of [
          // The text before the token shares its run, or its first letter was sent already.
          [`x${skills},x${next.slice(0, 3)}`, next.slice(3)],
          [`${skills}x`, next.slice(0, 1), next.slice(1)],
          [next.slice(0, 1), next.slice(1, 9), next.slice(9)],
          [`word ${next.slice(0, 1)}`, next.slice(1, -1), next.slice(-1)],
        ])
          for (let at = 1; at < pieces.length; at++) {
            const { live, emitted } = collect()

            for (const piece of pieces.slice(0, at)) live.deliver(say[kind](piece))
            for (const update of updates) live.deliver(update)
            for (const piece of pieces.slice(at)) live.deliver(say[kind](piece))
            live.deliver(say[kind](' done'))
            live.flush()
            expect(emitted().replaceAll(/[<>|]/gu, '')).not.toContain(next.slice(-12, -1))
            expect(emitted().replaceAll(/[<>]/gu, '')).toEndWith(' done')
          }
    },
  )

test('a token that the end of a turn cuts off is not shown', () => {
  for (const next of [token, skills, delegated])
    for (let at = 40; at < next.length; at++) {
      const { live, emitted } = collect()

      live.deliver(say.text(`see ${next.slice(0, at)}`))
      live.flush()
      expect(emitted()).toBe('see [redacted]')
    }
})

test('an ES256 token that the end of a turn cuts off is not shown', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })

  await setInternalTokenSignerForTest(
    localSigner(privateKey.export({ type: 'pkcs8', format: 'pem' })),
  )
  try {
    const es256 = await mintPreviewMcpToken({
      userId: 'u1',
      sessionId: 'conv-1',
      teamId: 't1',
      apiOrigin: 'https://backend.test',
    })

    for (let at = es256.indexOf('.') + 1; at < es256.length; at++) {
      const { live, emitted } = collect()

      live.deliver(say.text(`see ${es256.slice(0, at)}`))
      live.flush()
      expect(emitted()).toBe('see [redacted]')
    }
  } finally {
    await setInternalTokenSignerForTest(null)
  }
})

// The length of a whole signature of each algorithm.
for (const [alg, length] of Object.entries({
  HS256: 43,
  HS384: 64,
  HS512: 86,
  ES256: 86,
  ES384: 128,
  EdDSA: 86,
  RS256: 342,
}))
  test(`a whole ${alg} token of another issuer is one key at the end of a turn`, () => {
    const header = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url')
    const foreign = `${header}.${token.split('.')[1]}.${'Ab3_'.repeat(86).slice(0, length)}`

    for (const size of [foreign.length, 7]) {
      const { live, emitted } = collect()

      for (let at = 0; at < foreign.length; at += size)
        live.deliver(say.text(foreign.slice(at, at + size)))
      live.flush()
      expect(emitted()).toBe('[REDACTED:jwt]')
    }
  })

test('text after a replaced run, or in the next turn, stays as it is', () => {
  const { live, emitted } = collect()
  const run = () => live.deliver(say.text(skills))

  run()
  live.deliver(say.text('more'))
  live.deliver(say.text(', then text'))
  run()
  live.deliver({ kind: 'status', status: 'idle' })
  live.deliver(say.text('Next turn'))
  live.flush()
  expect(emitted()).toBe('[redacted], then text[redacted]|status|Next turn')
})

test('text that ends a turn neither delays nor changes the next turn', () => {
  const ends = [
    'PR https://github.com/nuphos/nuphos/pull/8133',
    'see github.com/nuphos/nuphos',
    'nuphos',
    'it starts with eyJ',
    'it starts with eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'see eyJhbGciOiJub25lIn0.eyJhIjoxfQ.c2ln',
    'its format is nuphos-runtime-skills-v1.',
    'its format is nuphos-runtime-skills-v1',
    `see ${foreignHs256}`,
    `see ${skills}`,
    `see ${token}`,
  ]

  for (const kind of ['text', 'thought'] as const)
    for (const end of ends)
      for (const next of ['檢查中。', 'Next', 'OK', 'Done.', '1'])
        for (const pieces of [[next], Array.from(next), [next.slice(0, 1), next.slice(1)]]) {
          const { live, emitted } = collect()

          live.deliver(say[kind](end))
          live.deliver({ kind: 'status', status: 'idle' })
          for (const piece of pieces) live.deliver(say[kind](piece))
          live.deliver(between['a tool call']!)
          live.deliver(say[kind]('完成。'))
          live.flush()
          expect(emitted().replaceAll(/[<>]/gu, '')).toBe(
            `${redactTokenShapesSync(end.replace(skills, '[redacted]').replace(token, '[redacted]'))}|status|${next}|agent|完成。`,
          )
        }
})

test('the first word after a token that the end of a turn cut off stays', () => {
  for (const next of [token, skills, delegated])
    // Any closer to its end, the word would complete the signature.
    for (let at = 40; at < next.length - 'Next'.length; at++) {
      const { live, emitted } = collect()

      live.deliver(say.text(`see ${next.slice(0, at)}`))
      live.deliver({ kind: 'status', status: 'idle' })
      live.deliver(say.text('Next turn'))
      live.flush()
      expect(emitted()).toBe('see [redacted]|status|Next turn')
    }
})

test('a token that other updates cut again and again is not shown piece by piece', () => {
  for (const next of [token, skills])
    for (const size of [1, 2, 3]) {
      const { live, emitted } = collect()

      for (let at = 0; at < next.length; at += size) {
        live.deliver(say.text(next.slice(at, at + size)))
        live.deliver(between['a tool call']!)
      }
      live.flush()
      const shown = emitted().replaceAll(/\[redacted\]|\|agent\|/gu, '')

      // No more than the header every token has, and the two characters that may be a word.
      expect(shown.length).toBeLessThanOrEqual(next.split('.')[0]!.length + 3)
    }
})

test('a short reply stays after interruptions and the end of a turn cut a token off', () => {
  for (const reply of ['OK', 'No']) {
    const { live, emitted } = collect()

    for (const piece of [`see ${skills.slice(0, 25)}`, ...Array.from(skills.slice(25, 29))]) {
      live.deliver(say.text(piece))
      live.deliver(between['a tool call']!)
    }
    live.deliver({ kind: 'status', status: 'idle' })
    live.deliver(say.text(reply))
    live.flush()
    expect(emitted().endsWith(`|status|${reply}`)).toBe(true)
  }
})

test('the first word after a tool call stays when the text before it names the token format', () => {
  const { live, emitted } = collect()

  live.deliver(say.text('it reads nuphos-runtime-skills-v1.token'))
  live.deliver(between['a tool call']!)
  live.deliver(say.text('Next'))
  live.deliver(between['a tool call']!)
  live.flush()
  expect(emitted()).toBe('it reads [redacted]|agent|Next|agent|')
})

test('a token that the end of a turn splits is caught wherever it is split', () => {
  for (const next of [token, skills, delegated])
    for (let at = 1; at < next.length; at++) {
      const { live, emitted } = collect()

      live.deliver(say.text(`see github.com/nuphos/${next.slice(0, at)}`))
      live.deliver({ kind: 'status', status: 'idle' })
      live.deliver(say.text(`${next.slice(at)} done`))
      live.flush()
      expect(emitted()).toEndWith('[redacted] done')
      expect(emitted()).not.toContain(next.slice(-12))
    }
})

test('a token cut off by the end of a turn is caught when small pieces go on with it', () => {
  for (const next of [token, skills, delegated])
    for (let at = 1; at < 60; at++) {
      const { live, emitted } = collect()

      live.deliver(say.text(`see ${next.slice(0, at)}`))
      live.deliver({ kind: 'status', status: 'idle' })
      for (const piece of next.slice(at)) live.deliver(say.text(piece))
      live.deliver(say.text(' done'))
      live.flush()
      expect(emitted()).toMatch(/\|status\|.{0,2}\[redacted\] done$/u)
    }
})

test('a token that begins a piece is caught however short that piece is', () => {
  for (const kind of ['text', 'thought'] as const)
    for (const next of [token, skills, delegated])
      for (const before of ['Working', 'Working e', 'Working n', 'eyJ'])
        for (let at = 1; at < next.length; at++)
          for (const after of ['', ' done']) {
            const { live, emitted } = collect()

            for (const piece of [before, next.slice(0, at), next.slice(at), after])
              live.deliver(say[kind](piece))
            live.flush()
            const shown = emitted().replaceAll(/[<>]/gu, '')

            // The first letter may be sent before the rest arrives.
            expect([
              `${before}[redacted]${after}`,
              `${before}${next[0]}[redacted]${after}`,
            ]).toContain(shown)
          }
}, 30_000)

test('a token in pieces of one or two characters is caught right after a word', () => {
  for (const next of [token, skills, delegated])
    for (const size of [1, 2]) {
      const { live, emitted } = collect()

      live.deliver(say.text('Working'))
      for (let at = 0; at < next.length; at += size)
        live.deliver(say.text(next.slice(at, at + size)))
      live.deliver(say.text(' done'))
      live.flush()
      expect(emitted()).toMatch(/^Working[en]?\[redacted\] done$/u)
    }
})

test('words sent one character at a time stay as they are', () => {
  const words = 'nuphos-engineer-nneenn-eleven keyed eyelid nu ey nuphos-runtime-skills even'
  const { live, emitted } = collect()

  for (const letter of words) live.deliver(say.text(letter))
  live.flush()
  expect(emitted()).toBe(words)
})

test('a token is caught after an escape split around another update or message', () => {
  const toolCall = between['a tool call']!

  for (const kind of ['text', 'thought'] as const)
    for (const next of [token, skills, delegated])
      for (const escape of ['%3D', '%253D', String.raw`\n`, String.raw`\u003d`])
        for (let split = 1; split < escape.length; split++)
          for (const at of [1, 2, 40, next.length - 1]) {
            const { live, emitted } = collect()

            live.deliver(say[kind](`see ${escape.slice(0, split)}`))
            live.deliver(toolCall)
            live.deliver(say[kind](escape.slice(split) + next.slice(0, at)))
            live.deliver(say[kind](`${next.slice(at)} done`))
            live.flush()
            const shown = emitted().replaceAll(/[<>]|\|agent\|/gu, '')

            expect([
              `see ${escape}[redacted] done`,
              `see ${escape}${next[0]}[redacted] done`,
            ]).toContain(shown)
          }
})

test('a token that begins right after a letter inside a piece is caught', () => {
  for (const kind of ['text', 'thought'] as const)
    for (const next of [token, skills, delegated])
      for (const after of ['', ' done'])
        for (let at = 1; at < next.length; at++) {
          const { live, emitted } = collect()

          for (const piece of [`x${next.slice(0, at)}`, next.slice(at), after])
            live.deliver(say[kind](piece))
          live.flush()
          const shown = emitted().replaceAll(/[<>]/gu, '')

          expect([`x[redacted]${after}`, `x${next[0]}[redacted]${after}`]).toContain(shown)
        }
})

test.each([
  ['\\u0061', 'a'],
  ['\\u005F', '_'],
  ['\\u0039', '9'],
])('a token right after the escape %s in a frame is caught', (escape, sent) => {
  for (const kind of ['agent_message_chunk', 'agent_thought_chunk'])
    for (const next of [token, skills, delegated, `${skills}/x${token}`])
      for (const after of [' done', '\n', ', done', '']) {
        const splits = [[`see @${next}${after}`]]

        for (let at = 2; at <= next.length; at++)
          splits.push([`see @${next.slice(0, at)}`, `${next.slice(at)}${after}`])
        for (const pieces of splits) {
          const shown = streamFrames(pieces, kind, escape).replaceAll(/[<>]/gu, '')

          for (const part of next.match(/[\w-]{43}/gu)!) expect(shown).not.toContain(part)
          expect(shown.startsWith(`see ${sent}`) && shown.endsWith(after)).toBe(true)
        }
      }
})

test('a run that mixes tokens with other text is caught, split at every point', () => {
  const foreign = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'
  const runs = [
    `eyJa.b.c-${skills}`,
    `${foreign}.${skills}`,
    `eyJa.b.${token}`,
    `${skills}x${token}`,
    `${skills}eyJa${token}`,
    `${token}nuphos-${skills}_1`,
    `${skills}.${delegated}-${foreign}`,
    `${delegated}.${skills}${token}/x${token}`,
  ]

  for (const kind of ['agent_message_chunk', 'agent_thought_chunk'])
    for (const run of runs)
      for (let at = 0; at <= run.length; at++) {
        const shown = streamFrames([`see ${run.slice(0, at)}`, `${run.slice(at)} done`], kind)

        expect(shown.replaceAll(/[<>]/gu, '')).toEndWith(' done')
        for (const each of [token, skills, delegated])
          expect(shown.replaceAll(/[<>]/gu, '')).not.toContain(each.slice(-12))
      }
})

test('text that goes on with a replaced run is dropped, and the next message is not', () => {
  for (const next of [token, skills, delegated]) {
    const { live, emitted } = collect()

    for (const text of [`see ${next}`, 'abc', '_1', ', then'])
      live.deliver({ kind: 'text', text, messageId: 'm1' })
    live.deliver({ kind: 'text', text: ` ${next}`, messageId: 'm1' })
    live.deliver({ kind: 'text', text: 'Next message', messageId: 'm2' })
    live.deliver({ kind: 'text', text: ` ${next}`, messageId: 'm2' })
    live.deliver(between['a tool call']!)
    live.deliver({ kind: 'text', text: 'After the call', messageId: 'm2' })
    live.flush()
    expect(emitted()).toBe(
      'see [redacted], then [redacted]Next message [redacted]|agent|After the call',
    )
  }
})

test('the next message stays whole after a token whose signature spells the start of one', () => {
  const has = (each: string) => /.eyJ/u.test(each.split('.').at(-1)!)
  // About 6,500 tries each. Minting logs every token, which on CI alone outlasted the test's
  // time limit, so sign the claims of a minted one directly.
  const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as object
  let signed = token
  let named = skills
  let jti = 0
  let now = Date.now()

  while (!has(signed)) signed = signClaims({ ...claims, jti: String(jti++) })
  while (!has(named)) named = mintRuntimeSkillsToken('t1', 'u1', now++)
  for (const next of [signed, named, `${signed}.${named}`, `${named}${signed}`]) {
    for (const call of [true, false]) {
      const { live, emitted } = collect()

      live.deliver({ kind: 'text', text: `see ${next}`, messageId: 'm1' })
      if (call) live.deliver(between['a tool call']!)
      live.deliver({ kind: 'text', text: 'Important result', messageId: 'm2' })
      live.flush()
      expect(emitted().replace('|agent|', '')).toEndWith('[redacted]Important result')
    }
    expect(streamFrames([`see ${next}`, '.', ' Done.'])).toEndWith('[redacted]. Done.')
  }
})

test('the next message stays whole after a skills token, also when it begins like a token', () => {
  for (const text of [skills, `${skills}/`, `${skills}, then/`]) {
    const { live, emitted } = collect()

    live.deliver({ kind: 'text', text, messageId: 'm1' })
    live.deliver({ kind: 'text', text: 'eyJust a word', messageId: 'm2' })
    live.flush()
    expect(emitted()).toEndWith('eyJust a word')
  }
})

test('a token after text that reads like a header is caught, split around a tool call', () => {
  for (const start of [`${skills}xeyJa.`, 'nuphos-runtime-skills-v1.eyJa.'])
    for (let at = 1; at < token.length; at++) {
      const { live, emitted } = collect()

      live.deliver({ kind: 'text', text: `see ${start}${token.slice(0, at)}` })
      live.deliver(between['a tool call']!)
      live.deliver({ kind: 'text', text: `${token.slice(at)} done` })
      live.flush()
      expect(emitted()).not.toContain(token.slice(-12))
    }
})

test('a sentence that ends right after a token keeps its period', () => {
  for (const next of [token, skills, delegated])
    expect(streamFrames([`see ${next}`, '.', ' Done.'])).toBe('see [redacted]. Done.')
})

test('a run that goes on for a long time stays quick', () => {
  const { live, emitted } = collect()

  live.deliver({ kind: 'text', text: skills })
  for (let i = 0; i < 20_000; i++) live.deliver({ kind: 'text', text: 'eyJ.' })
  live.flush()
  expect(emitted()).toBe('[redacted]')
})

test('a long run that only looks like tokens stays quick and stays as it is', () => {
  const { live, emitted } = collect()
  const text = '%3DeyJ'.repeat(5000)
  const start = performance.now()

  for (let i = 0; i < text.length; i += 4)
    live.deliver({ kind: 'text', text: text.slice(i, i + 4) })
  live.flush()
  expect(emitted()).toBe(text)
  expect(performance.now() - start).toBeLessThan(3000)
})

test.each([
  ['a character that ends it', '!'],
  ['parts that no token has', '.x.y.z'],
])('repeated token headers before %s stay quick at the end of a turn', (_name, end) => {
  const { live, emitted } = collect()
  const text = 'eyJhbGciOiJFUzI1Ni'.repeat(20_000)
  const start = performance.now()

  live.deliver({ kind: 'text', text: text + end })
  live.flush()
  live.deliver({ kind: 'text', text })
  live.flush()
  live.deliver({ kind: 'text', text: '! next' })
  live.flush()
  expect(emitted()).toBe(`${text}${end}${text}! next`)
  expect(performance.now() - start).toBeLessThan(3000)
})

test.each(['agent_message_chunk', 'agent_thought_chunk'])(
  'only the text of a %s frame stays as it was sent',
  (sessionUpdate) => {
    for (const secret of [token, skills]) {
      const frame = (value: string, text: string) => ({
        params: {
          sessionId: value,
          update: {
            sessionUpdate,
            messageId: value,
            content: { type: 'text', text },
            _meta: { value },
          },
        },
      })

      for (const text of [`see ${secret} done`, 'see this'])
        expect(parseRuntimeFrame(JSON.stringify(frame(`id-${secret}`, text)))).toEqual(
          frame('id-[redacted]', text),
        )
    }
  },
)

test('a token in the message id of streamed text is not passed on', () => {
  for (const secret of [token, skills]) {
    const seen: OpenAbSessionUpdate[] = []
    const live = redactStreamedUpdates((update) => seen.push(update))
    const frame = parseRuntimeFrame(
      JSON.stringify({
        params: {
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: secret,
            content: { text: 'Hello.' },
          },
        },
      }),
    ) as { params: { update: Record<string, unknown> } }
    const update = chunkUpdate('agent_message_chunk', frame.params.update)

    if (update) live.deliver(update)
    live.flush()
    expect(seen).toEqual([{ kind: 'text', text: 'Hello.', messageId: '[redacted]' }])
  }
})
