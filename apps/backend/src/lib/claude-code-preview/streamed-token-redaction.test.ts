import { generateKeyPairSync } from 'node:crypto'

import { expect, test } from 'bun:test'

import { setInternalTokenSignerForTest } from '@/lib/internal-token'
import { localSigner } from '@/lib/internal-token/signer'

import { mintPreviewMcpToken } from './mcp-token'
import { redactStreamedUpdates } from './streamed-token-redaction'

import type { OpenAbSessionUpdate } from './openab-acp-updates'

const token = await mintPreviewMcpToken({
  userId: 'u1',
  sessionId: 'conv-1',
  teamId: 't1',
  apiOrigin: 'https://backend.test',
})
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
