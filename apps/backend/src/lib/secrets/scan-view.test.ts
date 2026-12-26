import { readFileSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

import { findSecretBearingContent } from '../agent/memory-native/store/shared'

import { HIDDEN } from './hidden-chars.fixture'
import {
  findEmbeddedSecret,
  findSecrets,
  redactSecrets,
  redactSecretsSync,
  redactTokenShapes,
  redactTokenShapesSync,
} from './scan'
import { scanView, withoutHidden } from './scan-view'

// [name, text around the token, token]. The hidden character goes inside the token.
const TOKENS: [string, string, string][] = [
  ['ghp_', 'key ', 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'],
  ['AKIA', 'id ', 'AKIAIOSFODNN7EXAMPLQ'],
  [
    'Bearer JWT',
    'Authorization: Bearer ',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4eXoxMjMifQ.c2lnbmF0dXJlZmFrZTEyMzQ1Ng',
  ],
  ['nup_', 'tok ', 'nup_abcdefghijklmnopqrstuvwxyz012345'],
  ['sk-proj', 'k ', 'sk-proj-Abcdefghijklmnopqrstuvwxyz0123456789XYZ'],
  ['random32', 'value ', 'Q7xK2mPz9LwR4tYvB8nC3hJ6sF1dG5aE'],
]

describe('invisible format characters inside a token', () => {
  for (const [charName, char] of Object.entries(HIDDEN)) {
    for (const [kind, before, token] of TOKENS) {
      test(`${kind} split by a ${charName}`, async () => {
        const split = `${token.slice(0, 9)}${char}${token.slice(9)}`
        const text = `${before}${split} end`
        const plain = await redactSecrets(`${before}${token} end`)

        expect(plain.redactedCount).toBeGreaterThan(0)
        const result = await redactSecrets(text)

        expect(result.redactedCount).toBe(plain.redactedCount)
        expect(result.redacted).toBe(plain.redacted)
        expect(result.redacted.includes(char)).toBe(false)
        expect(redactSecretsSync(text)).toBe(redactSecretsSync(`${before}${token} end`))
        expect(await findEmbeddedSecret(text)).toBe(
          await findEmbeddedSecret(`${before}${token} end`),
        )
      })
    }
  }

  test('hidden characters around and inside a token are all covered by the range', async () => {
    const [, , token] = TOKENS[0]!
    const text = `a \u200B${token.slice(0, 6)}\u200D\u2060${token.slice(6)}\u200B b`
    const [finding] = await findSecrets(text, 'tokenShapes')

    expect(finding?.kind).toBe('github-token')
    expect(text.slice(...finding!.range)).toBe(`${token.slice(0, 6)}\u200D\u2060${token.slice(6)}`)
    expect(await redactTokenShapes(text)).toBe('a \u200B[REDACTED:github-token]\u200B b')
    expect(redactTokenShapesSync(text)).toBe('a \u200B[REDACTED:github-token]\u200B b')
  })

  test('ranges stay correct after characters outside the basic plane', async () => {
    const token = 'AKIAIOSFODNN7EXAMPLQ'
    const text = `😀\u{E0041} x ${token.slice(0, 5)}\u200B${token.slice(5)} 😀 tail`
    const result = await redactSecrets(text)

    expect(result.redacted).toBe('😀\u{E0041} x [REDACTED:aws-access-key-id] 😀 tail')
  })

  test('a BOM after an assignment does not hide the value', async () => {
    for (const text of ['password:\uFEFF hunter2secretVal', 'password: \uFEFFhunter2secretVal']) {
      const result = await redactSecrets(text)

      expect(result.redacted).not.toContain('hunter2secretVal')
      expect(result.redactedCount).toBeGreaterThan(0)
      expect(redactSecretsSync(text)).not.toContain('hunter2secretVal')
    }
  })

  test('a token inside an e2e1 envelope still counts once hidden characters are removed', async () => {
    const text = `e2e1.1.${'A'.repeat(70)} ghp_ABCDEFGHIJKLMNO\u200BPQRSTUVWXYZ0123456789`

    expect((await redactSecrets(text)).redacted).toContain('[REDACTED:github-token]')
  })

  test('the memory write gate rejects a split token', async () => {
    const split = 'ghp_ABCDEFGHIJ\u200BKLMNOPQRSTUVWXYZ0123456789'

    expect(await findSecretBearingContent({ title: 'note', body: [`see ${split}`] })).toContain(
      'github-token',
    )
    expect(
      await findSecretBearingContent({ body: 'password:\uFEFF hunter2secretVal' }),
    ).not.toBeNull()
  })
})

describe('text without secrets stays byte-identical', () => {
  const samples = [
    'family 👨‍👩‍👧‍👦 and flag 🏳️‍🌈 and 👍🏽',
    '日本語のテキストと中文內容，沒有任何密碼。',
    'مرحبا بالعالم \u200F שלום עולם \u200E mixed',
    'soft\u00ADhyphen and zero\u200Bwidth and \uFEFFbom',
    'emoji \uFE0F ❤️ ☀️ with selectors',
    'আমি বাংলা বলি ক্ষ and हिन्दी \u200D joiner',
  ]

  for (const text of samples) {
    test(JSON.stringify(text), async () => {
      expect(await findSecrets(text)).toEqual([])
      const result = await redactSecrets(text)

      expect(result.redacted).toBe(text)
      expect(result.redactedCount).toBe(0)
      expect(redactSecretsSync(text)).toBe(text)
      expect(await findSecretBearingContent(text)).toBeNull()
    })
  }

  test('text without hidden characters takes no view', () => {
    expect(scanView('plain ascii and 日本語 😀')).toBeNull()
  })
})

// The runtime may cut a running command's output at whitespace or in its `is_break` ranges, before
// masking sees it. A cut next to a character the view removes could split a key, so no range holds one.
describe('where the runtime may cut a command’s output', () => {
  test('no range holds a character the view removes', () => {
    const source = readFileSync(
      new URL(
        '../../../../runtime/openab/crates/openab-core/src/acp/terminal_output.rs',
        import.meta.url,
      ),
      'utf8',
    )
    const body = /fn is_break\(c: char\) -> bool \{(.*?)\n\}/su.exec(source)?.[1] ?? ''
    const ranges = [...body.matchAll(/'\\u\{(\w+)\}'\.\.='\\u\{(\w+)\}'/gu)]
    const removed: string[] = []

    for (const [, from, to] of ranges) {
      for (let code = parseInt(from!, 16); code <= parseInt(to!, 16); code++) {
        if (withoutHidden(String.fromCodePoint(code)) === '') removed.push(code.toString(16))
      }
    }
    expect(ranges.length).toBeGreaterThan(0)
    expect(removed).toEqual([])
  })
})
