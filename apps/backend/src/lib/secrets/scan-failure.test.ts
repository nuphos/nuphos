import { expect, spyOn, test } from 'bun:test'

import * as signed from '@/lib/claude-code-preview/signed-token-redaction'
import { parseRuntimeFrame } from '@/lib/claude-code-preview/runtime-frame'

import * as view from './codeless-view'
import * as rule from './nuphos-rule'
import * as scan from './scan'
import * as merge from './scan-merge'
import { redactTokenShapesIn } from './scan-value'
import * as codes from './terminal-codes'
import { body } from './terminal-codes.fixture'

const KEY = `ghp_${body(36)}`
const TEXT = `\u001b[mone ${KEY.slice(0, 9)}\u001b[31m${KEY.slice(9)} two ${KEY} three`
const JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ${body(40)}.${body(20)}`

const CALLS: [string, object][] = [
  ['codelessView', view],
  ['codesIn', codes],
  ['withoutCodes', codes],
  ['mergeFindings', merge],
  ['sealedSpans', merge],
  ['findNuphosSecrets', rule],
]
const READERS: [string, () => unknown][] = [
  ['redactTokenShapesSync', () => scan.redactTokenShapesSync(TEXT)],
  ['redactSecretsSync', () => scan.redactSecretsSync(TEXT)],
  ['redactTokenShapesIn', () => redactTokenShapesIn({ output: [TEXT] })],
  ['redactTokenShapes', () => scan.redactTokenShapes(TEXT)],
  ['redactSecrets', () => scan.redactSecrets(TEXT)],
  ['findEmbeddedSecret', () => scan.findEmbeddedSecret(TEXT)],
]

/** Runs `read` once for each call of `name`, which then throws. Every one has to throw as well. */
async function throwsAtEveryCall(name: string, module: object, read: () => unknown) {
  const target = module as Record<string, (...args: unknown[]) => unknown>
  const original = target[name]!

  for (let at = 1; ; at++) {
    let calls = 0
    const spy = spyOn(target, name).mockImplementation((...args: unknown[]) => {
      if (++calls === at) throw new RangeError('too much')

      return original(...args)
    })
    const outcome = await Promise.resolve()
      .then(read)
      .then(
        () => 'returned',
        (error: unknown) => (error as Error).message,
      )
      .finally(() => {
        spy.mockRestore()
      })

    if (calls < at) return at - 1
    expect(outcome).toBe('too much')
  }
}

test.each(READERS)('%s returns nothing when a part of it throws', async (_name, read) => {
  for (const [name, module] of CALLS)
    expect(await throwsAtEveryCall(name, module, read)).toBeGreaterThan(0)
})

test('a frame from the runtime is not returned when a part of its reading throws', async () => {
  const update = { sessionUpdate: 'tool_call_update', rawOutput: { output: `TOKEN=${JWT}` } }
  const data = JSON.stringify({ method: 'session/update', params: { update } })

  for (const name of ['redactSignedTokens', 'redactLastTokens'])
    expect(await throwsAtEveryCall(name, signed, () => parseRuntimeFrame(data))).toBeGreaterThan(0)
})

test('text with 330,000 keys and a code is replaced whole', () => {
  const count = 330_000
  const keys = `AKIA${body(16).toUpperCase()} `.repeat(count)
  const marks = '[REDACTED:aws-access-key-id] '.repeat(count)
  const shown = scan.redactTokenShapesSync(`\u001b[m${keys}`)

  // By their hashes: a difference is too long to print.
  expect(Bun.hash(shown)).toBe(Bun.hash(`\u001b[m${marks}`))
}, 60_000)
