import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, test } from 'bun:test'

import { cliTokenKind, mintPrincipal, PersonActor, requirePerson } from './principal'

import type { PrincipalKind } from './principal'

// Typed over every kind, so a new one is answered here on purpose as well.
const EXPECTED: Record<PrincipalKind, 'person' | 'other'> = {
  session: 'person',
  personal: 'person',
  'mcp-oauth': 'person',
  chat: 'person',
  agent: 'other',
  bot: 'other',
  conversation: 'other',
  panel: 'other',
  device: 'other',
  system: 'other',
}
const kinds = Object.keys(EXPECTED) as PrincipalKind[]
const PEOPLE = kinds.filter((kind) => EXPECTED[kind] === 'person')
const OTHERS = kinds.filter((kind) => EXPECTED[kind] === 'other')

describe('a sign-in', () => {
  test.each(PEOPLE)('%s is the person, and is read back as such', (kind) => {
    const principal = mintPrincipal(kind, 'me')

    expect(principal).toMatchObject({ kind, userId: 'me' })
    const read: { userId: string; via: PrincipalKind } = PersonActor.read(requirePerson(principal))

    expect(read).toEqual({ userId: 'me', via: kind })
  })

  test.each(OTHERS)('%s acts on an account without being its person', (kind) => {
    const principal = mintPrincipal(kind, 'me')

    expect(principal).toEqual({ kind, userId: 'me', person: null })
    expect(() => requirePerson(principal)).toThrow('Only its person')
  })

  test('a request that never signed in is nobody', () => {
    expect(() => requirePerson(undefined)).toThrow('Only its person')
  })

  test('a CLI token is its own kind, and a Bot’s when it is bound to one', () => {
    const token = { id: 'k', name: 'k' }

    expect(cliTokenKind({ ...token, kind: 'personal' })).toBe('personal')
    expect(cliTokenKind({ ...token, kind: 'agent' })).toBe('agent')
    expect(cliTokenKind({ ...token, kind: 'agent', botSessionId: 'b' })).toBe('bot')
  })

  test('what it made cannot be changed afterwards', () => {
    const principal = mintPrincipal('agent', 'me') as { person: unknown }

    expect(() => {
      principal.person = mintPrincipal('session', 'me').person
    }).toThrow()
  })
})

describe('PersonActor', () => {
  test('nothing outside its module constructs one', () => {
    const Open = PersonActor as unknown as new (...args: unknown[]) => PersonActor

    expect(() => new Open(Symbol('mint'), 'me', 'session')).toThrow('Only a sign-in')
    expect(() => new (class extends Open {})('me')).toThrow('Only a sign-in')
    expect(() => Reflect.construct(PersonActor, ['me', 'session'])).toThrow('Only a sign-in')
  })

  test('it is not written to a row, a queue or a response', () => {
    const { person } = mintPrincipal('session', 'me')

    expect(() => JSON.stringify({ person })).toThrow('not stored or sent')
    expect(Object.keys(person!)).toEqual([])
  })
})

// Each of these files checks a credential itself, or acts where one was checked.
const MINTS = [
  'lib/byos/create-connector.ts',
  'middleware/auth/core.ts',
  'routes/agent-sessions.ts',
  'routes/agent/router.ts',
  'routes/discord/mode-command.ts',
  'routes/mcp.ts',
  'routes/teams/conversation-auth.ts',
]

describe('the source', () => {
  const src = join(import.meta.dir, '../..')
  const files = (readdirSync(src, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file) && !/[.-]test(?:ing)?\.tsx?$/.test(file))
    .filter((file) => !file.startsWith('lib/test/') && file !== 'lib/identity/principal.ts')
    .map((file) => ({ file, text: readFileSync(join(src, file), 'utf8') }))
  const matching = (pattern: RegExp) =>
    files
      .filter(({ text }) => pattern.test(text))
      .map(({ file }) => file)
      .sort((a, b) => a.localeCompare(b))

  test('makes a principal only where a credential is checked', () => {
    expect(matching(/\bmintPrincipal\b/)).toEqual(MINTS)
  })

  test('imports the module by name, so that list is complete', () => {
    const from = String.raw`['"](?:@/lib/identity|\.{1,2}(?:/[\w.-]+)*)/principal['"]`

    expect(matching(new RegExp(String.raw`\*\s+(?:as\s+\w+\s+)?from\s+${from}`))).toEqual([])
    expect(matching(new RegExp(String.raw`(?:import|require)\(\s*${from}`))).toEqual([])
    expect(
      matching(new RegExp(String.raw`export\s+(?:type\s+)?\{[^}]*\}\s+from\s+${from}`)),
    ).toEqual([])
  })

  test('says what signed in each time it says whose account it is', () => {
    const times = (key: string) =>
      files
        .map(({ file, text }) => ({
          file,
          times: [...text.matchAll(new RegExp(String.raw`\.set\(\s*'${key}'`, 'g'))].length,
        }))
        .filter((entry) => entry.times > 0)

    expect(times('userId')).not.toEqual([])
    expect(times('principal')).toEqual(times('userId'))
  })
})
